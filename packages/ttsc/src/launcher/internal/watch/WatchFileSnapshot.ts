import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MessageChannel,
  type MessagePort,
  Worker,
  receiveMessageOnPort,
} from "node:worker_threads";

import { workerModuleUrl } from "../../../internal/workerModuleUrl";
import { isMissingPathError } from "../../../system/path/isMissingPathError";

/**
 * Capture compiler and project input fingerprints. Large compiler admissions
 * share the reads with up to three short-lived workers (#2118). The topology
 * retains synchronous ownership of registration and event reconciliation.
 *
 * @evidence contracts/common.md#principled-implementation Single-file comparisons and bulk admission use the same metadata and SHA-256 reader. Registration checks subsequent movement against those stamps.
 * @evidence contracts/common.md#clear-and-simple-design The namespace owns snapshot acquisition and representation. WatchTopology decides membership and reports changes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No input depends on project size for its digest or identity. Size only selects reader concurrency.
 * @evidence contracts/common.md#meaningful-documentation The summary separates reading from watch registration. Each operation describes its result and lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation Node descriptors and bigint metadata preserve native paths and file ownership. Worker startup failure leaves the caller responsible for all remaining reads.
 * @evidence contracts/performance.md#efficient-algorithms Point reads scale with bytes. Admission also visits each new key and copies paths to at most three helpers.
 * @evidence contracts/performance.md#reuse-equivalent-work Metadata and bytes come from one descriptor per successful read. Callers retain the stamp for later comparisons.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each isolate keeps one reusable buffer. Descriptors close after reads. Helper threads and their message channels belong to one admission.
 */
export namespace WatchFileSnapshot {
  /**
   * Byte digest, modification stamp and physical file identity.
   *
   * @evidence contracts/common.md#principled-implementation Content holds modification time, change time and size. Owner holds device and inode. Missing metadata yields three empty fields.
   * @evidence contracts/common.md#clear-and-simple-design Separate fields distinguish metadata, bytes and replacement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts All fields derive from the observed file.
   * @evidence contracts/common.md#meaningful-documentation The stamp documents missing files and the three comparisons.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The value contains strings only.
   * @evidence contracts/performance.md#efficient-algorithms The stamp stores five integers and one fixed length digest or empty strings.
   * @evidence contracts/performance.md#reuse-equivalent-work The topology retains one stamp per tracked key until removal.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The stamp owns no handle.
   */
  export type Stamp = {
    content: string;
    fingerprint: string;
    owner: string;
  };

  /**
   * Return bigint metadata or undefined if the path cannot be read.
   *
   * @evidence contracts/common.md#principled-implementation A missing or inaccessible path yields undefined for the caller's comparison.
   * @evidence contracts/common.md#clear-and-simple-design A single metadata lookup supplies owner, size and times.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No platform or filename changes the lookup.
   * @evidence contracts/common.md#meaningful-documentation The return description covers unavailable metadata.
   * @evidence contracts/portability.md#os-neutral-implementation Node follows native path resolution and returns bigint fields.
   * @evidence contracts/performance.md#efficient-algorithms One synchronous lookup per call.
   * @evidence contracts/performance.md#reuse-equivalent-work A metadata probe avoids reading unchanged bytes on broad scans.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Node owns the stat operation and returns no open descriptor.
   */
  export function stat(location: string): fs.BigIntStats | undefined {
    try {
      return fs.statSync(location, { bigint: true, throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  }

  /**
   * Metadata, fingerprint, and physical-owner identities for a tracked file.
   *
   * Modification time, change time and size avoid a read on a broad scan. A
   * rewrite that restores the modification time still moves the change time,
   * which no ordinary call sets (#2147). A strong event compares the
   * fingerprint, so a timestamp collision cannot hide an edit and a
   * metadata-only notification does not create a build. Exact device and inode
   * values detect replacement even when Windows file IDs exceed the safe
   * integer range; they also identify a POSIX per-file watcher's owner.
   *
   * @evidence contracts/common.md#principled-implementation Absent stats clear every field. Numeric separators preserve each integer exactly.
   * @evidence contracts/common.md#clear-and-simple-design Strong and metadata comparisons consume the same representation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied fingerprint is kept only for a present entry.
   * @evidence contracts/common.md#meaningful-documentation The comment distinguishes strong checks from broad scans.
   * @evidence contracts/portability.md#os-neutral-implementation Bigint file identities preserve native precision.
   * @evidence contracts/performance.md#efficient-algorithms Formatting visits only the supplied integer fields.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller supplies metadata and the digest without another read.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned strings survive.
   */
  export function stamp(
    stats: fs.BigIntStats | undefined,
    fingerprint: string,
  ): Stamp {
    return stats === undefined
      ? { content: "", fingerprint: "", owner: "" }
      : {
          content: `${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}`,
          fingerprint,
          owner: `${stats.dev}:${stats.ino}`,
        };
  }

  /**
   * Whether the metadata of a present file that is equal to `before` proves its
   * bytes are too. A filesystem that records no change time, such as FAT,
   * leaves a rewrite with a restored modification time invisible there. A
   * failed read may still have metadata. Retry until bytes are known (#2190).
   *
   * @evidence contracts/common.md#principled-implementation Equality of time, size and owner counts only where the filesystem reports a change time; a missing file or failed read never holds.
   * @evidence contracts/common.md#clear-and-simple-design Every scan that may miss an event's name asks this one predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unsupported change time falls back to reading bytes instead of trusting the modification time.
   * @evidence contracts/common.md#meaningful-documentation The prose names the filesystem case that still needs the bytes.
   * @evidence contracts/portability.md#os-neutral-implementation The observed field decides rather than a platform or filesystem name.
   * @evidence contracts/performance.md#efficient-algorithms A missing digest short-circuits the metadata comparison.
   * @evidence contracts/performance.md#reuse-equivalent-work A held stamp keeps its digest without another read.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function holds(
    before: Stamp | undefined,
    stats: fs.BigIntStats | undefined,
  ): boolean {
    if (
      before === undefined ||
      before.fingerprint === "" ||
      stats === undefined ||
      stats.ctimeNs <= 0n
    )
      return false;
    const now = stamp(stats, "");
    return before.content === now.content && before.owner === now.owner;
  }

  /**
   * {@link stat} without holding the thread, so a scan of a whole Program leaves
   * it free to hear watchers (#2147).
   *
   * @evidence contracts/common.md#principled-implementation The same metadata and the same answer for an unavailable path as the synchronous lookup.
   * @evidence contracts/common.md#clear-and-simple-design Callers choose by whether their thread may wait.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No platform or filename changes the lookup.
   * @evidence contracts/common.md#meaningful-documentation The comment states why a second form exists.
   * @evidence contracts/portability.md#os-neutral-implementation Node follows native path resolution and returns bigint fields.
   * @evidence contracts/performance.md#efficient-algorithms One native lookup on Node's thread pool.
   * @evidence contracts/performance.md#reuse-equivalent-work A metadata probe avoids reading unchanged bytes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No descriptor survives the call.
   */
  export async function statAsync(
    location: string,
  ): Promise<fs.BigIntStats | undefined> {
    try {
      return await fs.promises.stat(location, { bigint: true });
    } catch {
      return undefined;
    }
  }

  // A path can become a FIFO between an event (or a stat) and the open.
  // Check the descriptor kind without first waiting for a writer (#3188).
  const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

  /** The operations used on a single asynchronous snapshot descriptor. */
  type SnapshotHandle = {
    stat(options: { bigint: true }): Promise<fs.BigIntStats>;
    read(
      buffer: Buffer,
      offset: number,
      length: number,
      position: null,
    ): Promise<{ bytesRead: number }>;
    close(): Promise<void>;
  };
  type OpenSnapshot = (file: string, flags: number) => Promise<SnapshotHandle>;

  /**
   * {@link read} without holding the thread while the disk answers.
   *
   * A positive size bounds the digest even if the file grows. A stream with
   * size zero can still have data, so read it to EOF.
   *
   * @evidence contracts/common.md#principled-implementation One handle binds the metadata and the digest; non-files and failed reads yield an empty digest as the synchronous read does.
   * @evidence contracts/common.md#clear-and-simple-design The result has the synchronous read's shape, so one stamp serves both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The digest covers the bytes the handle returned.
   * @evidence contracts/common.md#meaningful-documentation The comment states how it differs from the synchronous read.
   * @evidence contracts/portability.md#os-neutral-implementation Node opens the native path; a rejected directory open still receives a metadata probe.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the file's bytes plus at most one fallback stat.
   * @evidence contracts/performance.md#reuse-equivalent-work Each active read reuses its own buffer across short reads. One complete chunk needs no streaming hash.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The handle closes in finally. Each reader holds at most 64 KiB of file bytes, independent of the file size.
   */
  export async function readAsync(
    location: string,
    open: OpenSnapshot = fs.promises.open,
  ): Promise<{
    fingerprint: string;
    stats: fs.BigIntStats | undefined;
  }> {
    try {
      const handle = await open(location, readFlags);
      try {
        const stats = await handle.stat({ bigint: true });
        if (!stats.isFile()) return { fingerprint: "", stats };
        let remaining = Number(stats.size) || Infinity;
        const buffer = Buffer.allocUnsafe(
          stats.size === 0n
            ? 4096
            : Math.min(remaining, WATCH_FILE_READ_BUFFER.length),
        );
        let hash: crypto.Hash | undefined;
        for (;;) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(remaining, buffer.length),
            null,
          );
          const bytes = buffer.subarray(0, bytesRead);
          if (
            hash === undefined &&
            (bytesRead === remaining || bytesRead === 0)
          )
            return {
              fingerprint:
                bytesRead === 0
                  ? EMPTY_SHA256
                  : crypto.hash("sha256", bytes, "hex"),
              stats,
            };
          hash ??= crypto.createHash("sha256");
          if (bytesRead === 0) break;
          hash.update(bytes);
          remaining -= bytesRead;
          if (remaining === 0) break;
        }
        return { fingerprint: hash.digest("hex"), stats };
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (isMissingPathError(error))
        return { fingerprint: "", stats: undefined };
      return { fingerprint: "", stats: await statAsync(location) };
    }
  }

  /**
   * The later of a stat's modification and change times, in milliseconds with
   * the microseconds as a fraction, so a time keeps the granularity its
   * filesystem recorded it with.
   *
   * @evidence contracts/common.md#principled-implementation Take the later time before truncating nanoseconds to microseconds. Missing metadata has no timestamp.
   * @evidence contracts/common.md#clear-and-simple-design Membership and registration compare the same epoch value.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Access time cannot move the result.
   * @evidence contracts/common.md#meaningful-documentation The comment defines units and precision.
   * @evidence contracts/portability.md#os-neutral-implementation Node bigint timestamps share epoch units on supported filesystems.
   * @evidence contracts/performance.md#efficient-algorithms One comparison and two unit conversions.
   * @evidence contracts/performance.md#reuse-equivalent-work The supplied observation avoids another stat.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only a number or undefined escapes.
   */
  export function changedAt(
    stats: fs.BigIntStats | undefined,
  ): number | undefined {
    if (stats === undefined) return undefined;
    const latest =
      stats.mtimeNs > stats.ctimeNs ? stats.mtimeNs : stats.ctimeNs;
    return Number(latest / 1_000n) / 1_000;
  }

  /**
   * When the entry at `location` itself last changed, in the unit of
   * `changedAt`. A link is not followed: its folder hears the link appear or
   * move, never its target change.
   *
   * @returns Undefined for an absent entry and for one the system refuses.
   * @evidence contracts/common.md#principled-implementation The entry's own metadata tells its time. A missing one has none.
   * @evidence contracts/common.md#clear-and-simple-design One lookup joined with the rule that picks the later time.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal yields no guessed time.
   * @evidence contracts/common.md#meaningful-documentation The prose states what differs from `changedAt` of a followed path.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads the metadata of a link on every system.
   * @evidence contracts/performance.md#efficient-algorithms One metadata lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call asks for the present time.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only a number escapes.
   */
  export function entryChangedAt(location: string): number | undefined {
    try {
      return changedAt(
        fs.lstatSync(location, { bigint: true, throwIfNoEntry: false }),
      );
    } catch {
      return undefined;
    }
  }

  /**
   * Reusable synchronous read buffer shared by `read` so snapshotting thousands
   * of Program files allocates no per-file Buffer (#2113).
   */
  const WATCH_FILE_READ_BUFFER = Buffer.allocUnsafe(64 * 1024);
  const EMPTY_SHA256 =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

  /**
   * Read a file's bigint metadata and SHA-256 content digest through a single
   * open file descriptor, avoiding a redundant `statSync` open/close and
   * per-file buffer allocation (#2113).
   *
   * @evidence contracts/common.md#principled-implementation The descriptor binds metadata and the digest to one owner. Non-files and failed reads yield an empty digest. Unavailable stats remain undefined.
   * @evidence contracts/common.md#clear-and-simple-design Compiler and project readers share the descriptor and error policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The digest covers actual bytes up to the observed length or EOF.
   * @evidence contracts/common.md#meaningful-documentation The comment explains the single descriptor and buffer.
   * @evidence contracts/portability.md#os-neutral-implementation Node opens the native path. Directories rejected at open still receive a metadata probe.
   * @evidence contracts/performance.md#efficient-algorithms SHA-256 costs linear work in bytes read and at most one fallback stat; a file that fits the buffer is hashed in one call.
   * @evidence contracts/performance.md#reuse-equivalent-work Each isolate reuses one synchronous buffer and hashes before the next read.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Finally closes the descriptor even after a failed read. Each isolate holds 64 KiB of scratch space.
   */
  export function read(
    location: string,
    open: (file: string, flags: number) => number = fs.openSync,
  ): {
    fingerprint: string;
    stats: fs.BigIntStats | undefined;
  } {
    try {
      const descriptor = open(location, readFlags);
      try {
        const stats = fs.fstatSync(descriptor, { bigint: true });
        if (!stats.isFile()) return { fingerprint: "", stats };
        // Match readFileSync's snapshot length when stat reported a size.
        let remaining = Number(stats.size) || Infinity;
        const next = (): Buffer =>
          WATCH_FILE_READ_BUFFER.subarray(
            0,
            fs.readSync(
              descriptor,
              WATCH_FILE_READ_BUFFER,
              0,
              Math.min(remaining, WATCH_FILE_READ_BUFFER.length),
              null,
            ),
          );
        let bytes = next();
        // Nearly every source fits the buffer, and one call that hashes it
        // whole costs less than a hash object (samchon/ttsc#2894).
        if (bytes.length === 0) return { fingerprint: EMPTY_SHA256, stats };
        if (bytes.length === remaining)
          return { fingerprint: crypto.hash("sha256", bytes, "hex"), stats };
        const hash = crypto.createHash("sha256");
        while (bytes.length !== 0) {
          hash.update(bytes);
          remaining -= bytes.length;
          if (remaining <= 0) break;
          bytes = next();
        }
        return { fingerprint: hash.digest("hex"), stats };
      } finally {
        fs.closeSync(descriptor);
      }
    } catch (error) {
      if (isMissingPathError(error))
        return { fingerprint: "", stats: undefined };
      return { fingerprint: "", stats: stat(location) };
    }
  }

  // Amortize a message over 128 reads. Keep at least eight batches per lane
  // to cover startup and path cloning. On 45,348 inputs four readers took
  // 4.80 s versus 17.75 s for one and 4.46 s for eight (#2118).
  const batchSize = 128;
  type Batch = {
    start: number;
    values: { snapshot: Stamp; changedAt: number | undefined }[];
  };
  /**
   * Paths in admission order, shared batch cursor and private reply port.
   *
   * @evidence contracts/common.md#principled-implementation The shared cursor gives each claim a disjoint range of indices in the same path order.
   * @evidence contracts/common.md#clear-and-simple-design The port carries completed batches back to the sole owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every helper receives the actual admission paths.
   * @evidence contracts/common.md#meaningful-documentation The comment describes shared and private state.
   * @evidence contracts/portability.md#os-neutral-implementation Node clones path strings and transfers the port without shell parsing.
   * @evidence contracts/performance.md#efficient-algorithms Each worker receives a linear copy of paths and one shared integer.
   * @evidence contracts/performance.md#reuse-equivalent-work All helpers share the caller's cursor.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The owner closes its endpoint and terminates the helper on return.
   */
  export type Work = { files: string[]; cursor: Int32Array; port: MessagePort };

  function batch(files: string[], start: number): Batch {
    const values: Batch["values"] = [];
    const end = Math.min(start + batchSize, files.length);
    for (let i = start; i < end; ++i) {
      const { stats, fingerprint } = read(files[i]!);
      values.push({
        snapshot: stamp(stats, fingerprint),
        changedAt: changedAt(stats),
      });
    }
    return { start, values };
  }

  /**
   * Claim consecutive batches until the caller or another reader took the rest.
   *
   * @evidence contracts/common.md#principled-implementation Each atomic addition reserves one batch. The final batch ends at the file count.
   * @evidence contracts/common.md#clear-and-simple-design The helper only reads and replies. The owner handles missing replies.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts All readers use the same digest operation.
   * @evidence contracts/common.md#meaningful-documentation The comment states the claim and stop conditions.
   * @evidence contracts/portability.md#os-neutral-implementation Node worker ports carry structured values. The reader owns native paths.
   * @evidence contracts/performance.md#efficient-algorithms Linear in assigned bytes and paths plus one message per batch.
   * @evidence contracts/performance.md#reuse-equivalent-work The shared cursor partitions work without per-file messages.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The worker holds one batch at a time. Replies queue until the owner drains or closes the port.
   */
  export function assist({ files, cursor, port }: Work): void {
    readBatches(files, cursor, (reply) => port.postMessage(reply));
  }

  function readBatches(
    files: string[],
    cursor: Int32Array,
    deliver: (reply: Batch) => void,
  ): void {
    for (;;) {
      const start = Atomics.add(cursor, 0, batchSize);
      if (start >= files.length) return;
      deliver(batch(files, start));
    }
  }

  /**
   * Seed only newly admitted keys. Collect change times for a reporting build
   * or first listing.
   *
   * @evidence contracts/common.md#principled-implementation Each read uses one descriptor for bytes and metadata. An atomic cursor assigns disjoint batches. The caller fills any missing reply before publishing, including a batch interrupted by worker failure.
   * @evidence contracts/common.md#clear-and-simple-design Only the topology installs snapshots. Workers receive file paths and return ordered values with the first index of each batch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The concurrency policy applies to every large admission. Missing replies require actual reads.
   * @evidence contracts/common.md#meaningful-documentation The admission contract states which keys need stamps and when their change times matter. The batching policy records the concurrency measurements.
   * @evidence contracts/portability.md#os-neutral-implementation Node opens native paths without shell conversion. Bigint device and inode values retain Windows file IDs. The bootstrap uses workerModuleUrl and the caller can finish without workers.
   * @evidence contracts/performance.md#efficient-algorithms Linear in new paths and bytes plus at most one unfinished batch per helper. Helpers copy the path list and return compact stamps. The caller never waits for a helper to finish.
   * @evidence contracts/performance.md#reuse-equivalent-work Only missing baselines enter the batch. A completed batch supplies the content stamp, digest, owner and change time together.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each lane closes one descriptor at a time and reuses a 64 KiB buffer. The caller closes its ports and requests worker termination in finally. Input and reply storage scale with the admission.
   */
  export function seed(
    added: readonly [string, string][],
    snapshots: Map<string, Stamp>,
    changedAt?: Map<string, number | undefined>,
  ): void {
    if (added.length === 0) return;
    const files = added.map(([, file]) => file);
    const install = ({ start, values }: Batch): void => {
      for (const value of values) {
        const key = added[start++]![0];
        snapshots.set(key, value.snapshot);
        changedAt?.set(key, value.changedAt);
      }
    };
    const lanes =
      files.length < 16 * batchSize
        ? 1
        : Math.min(
            4,
            os.availableParallelism(),
            Math.floor(files.length / (8 * batchSize)),
          );
    if (lanes < 2) {
      for (let start = 0; start < files.length; start += batchSize)
        install(batch(files, start));
      return;
    }
    const cursor = new Int32Array(
      new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
    );
    const readers: { worker: Worker; port: MessagePort }[] = [];
    try {
      for (let i = 1; i < lanes; ++i) {
        const { port1, port2 } = new MessageChannel();
        try {
          const worker = new Worker(
            workerModuleUrl(
              path.join(
                __dirname,
                "watchSnapshotWorker" + path.extname(__filename),
              ),
            ),
            {
              workerData: { files, cursor, port: port2 } satisfies Work,
              transferList: [port2],
            },
          );
          // The owner reads every unreturned batch below, even after an
          // asynchronous bootstrap error or an interrupted read.
          worker.on("error", () => {});
          readers.push({ worker, port: port1 });
        } catch {
          port1.close();
          port2.close();
          break;
        }
      }
      readBatches(files, cursor, install);
      for (const { port } of readers) {
        for (
          let reply = receiveMessageOnPort(port);
          reply;
          reply = receiveMessageOnPort(port)
        )
          install(reply.message as Batch);
      }
    } finally {
      for (const { worker, port } of readers) {
        port.close();
        void worker.terminate();
      }
    }
    // Replies install whole batches. Never wait for a worker whose thread
    // might already have exited without sending its last reply.
    for (let start = 0; start < files.length; start += batchSize)
      if (!snapshots.has(added[start]![0])) install(batch(files, start));
  }
}
