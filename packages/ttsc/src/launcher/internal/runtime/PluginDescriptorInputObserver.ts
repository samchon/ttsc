import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { E2ETrace } from "../../../internal/E2ETrace";
import { RuntimeFilesystem } from "./RuntimeFilesystem";

/**
 * Observe an input that an isolated plugin descriptor evaluation read outside a
 * module resolution, such as an owning project config, as the NDJSON records
 * its parent loader reads. The inputs of module resolutions belong to
 * `PluginDescriptorInputRecorder`.
 *
 * An existing path is hashed and resolved between two readings of its metadata.
 * An absent one is proven by the metadata of its nearest existing ancestor and
 * read no further. Nothing is kept between calls.
 *
 * @evidence contracts/common.md#principled-implementation Metadata signatures, content digests and physical targets are observed through native filesystem semantics; an absent path carries its nearest existing ancestor's metadata, and symbolic-link ancestors are recorded separately so retargeting invalidates cache reuse.
 * @evidence contracts/common.md#clear-and-simple-design One internal namespace owns the observation of a named input while the recorder owns those of module resolutions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unstable or unreadable observations record unstable=true rather than fabricating stability, and production uses node:fs directly without monkey-patching globals.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs separate the two owners and state how present and absent paths are proven.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution, bigint lstat/stat and native realpath preserve platform link and case behavior without POSIX-only assumptions.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms Individual members state their traversal and syscall costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the filesystem afresh; no answer is shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained between calls.
 */
export namespace PluginDescriptorInputObserver {
  /**
   * Synchronous filesystem primitives used to observe descriptor inputs.
   * Production defaults directly to `node:fs`.
   *
   * @evidence contracts/common.md#principled-implementation Explicit filesystem operations preserve native lstat, stat, realpath and read semantics while allowing unit tests to count syscalls without replacing fs globals.
   * @evidence contracts/common.md#clear-and-simple-design Four minimal synchronous methods cover every metadata, physical-target and byte read the observer needs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production omits this override and calls node:fs directly.
   * @evidence contracts/common.md#meaningful-documentation Member comments name the exact node:fs equivalent of each method.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths pass unchanged to the underlying platform filesystem calls.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms An interface executes no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work An interface coordinates no caching.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An interface retains no state or handles.
   */
  export interface FilesystemOperations {
    /** Native lstatSync supporting `{ bigint: true }`. */
    lstatSync: typeof fs.lstatSync;
    /** Native statSync supporting `{ bigint: true }`. */
    statSync: typeof fs.statSync;

    /**
     * Resolve a path to its physical target, as `fs.realpathSync.native` does.
     *
     * @evidence contracts/common.md#principled-implementation Native physical resolution records the link target that cache validation compares against on warm reuse.
     * @evidence contracts/common.md#clear-and-simple-design Single-argument synchronous signature matches fs.realpathSync.native directly.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Production uses native realpath and preserves non-UTF-8 paths with a physical identity witness.
     * @evidence contracts/common.md#meaningful-documentation Names the exact node:fs operation this member wraps.
     * @evidence contracts/portability.md#os-neutral-implementation Passes native paths unchanged to the platform realpath implementation.
     *
     * @evidenceExclude contracts/performance.md#efficient-algorithms This signature supplies physical-path lookup; the observer chooses when to call it.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The filesystem seam owns no cache.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous resolution retains no handle or population.
     */
    realpathSyncNative: (file: string) => string;

    /**
     * Read a regular file's bytes, or return undefined for a nonregular handle.
     *
     * @evidence contracts/common.md#principled-implementation Synchronous byte reads supply the exact file contents hashed into descriptor input proofs.
     * @evidence contracts/common.md#clear-and-simple-design The read seam returns the bytes or an unavailable marker.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Production uses a guarded native descriptor read without replacing fs globals.
     * @evidence contracts/common.md#meaningful-documentation Names the exact node:fs byte-read operation this member wraps.
     * @evidence contracts/portability.md#os-neutral-implementation Passes native file paths unchanged and returns unmodified bytes.
     *
     * @evidenceExclude contracts/performance.md#efficient-algorithms This signature supplies byte access; the observer chooses when to read.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The filesystem seam owns no cache.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous reads complete before returning and retain no handle.
     */
    readFileSync: (file: string) => Buffer | undefined;
  }

  /**
   * One input observation request carried into NDJSON reporting.
   *
   * @evidence contracts/common.md#principled-implementation Carries the resolved path plus any caller-supplied prior proof fields for contradiction checks.
   * @evidence contracts/common.md#clear-and-simple-design Matches the exact JSON wire shape consumed by readTtsxDescriptorInputs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Optional proof fields preserve contradictions rather than overwriting them.
   * @evidence contracts/common.md#meaningful-documentation Field names match the parent loader's protocol directly.
   * @evidence contracts/portability.md#os-neutral-implementation Paths remain native resolved strings.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type executes no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record type coordinates no caching.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A record type retains no resources.
   */
  export interface InputRecord {
    hash?: string | null;
    realpath?: string | null;
    resolved: string;
    signature?: string;
    unstable?: boolean;
  }

  const DEFAULT_FS: FilesystemOperations = {
    lstatSync: fs.lstatSync,
    statSync: fs.statSync,
    realpathSyncNative: RuntimeFilesystem.realpathWitness,
    readFileSync: RuntimeFilesystem.readObservedRegularFile,
  };

  /** Stable public fingerprint for an existing directory candidate's kind. */
  const DIRECTORY_HASH = crypto
    .createHash("sha256")
    .update("ttsc:host-input:directory\0")
    .digest("hex");

  /**
   * What a path names. `metadata` is absent where it cannot serve as proof: the
   * path could not be inspected, or it is a broken link, whose own metadata does
   * not move when its target appears.
   */
  type Inspection =
    | { readonly kind: "missing" }
    | {
        readonly kind: "file" | "directory" | "other";
        readonly link: boolean;
        readonly metadata?: string;
      };

  /**
   * Observe one path and every symbolic link among its lexical ancestors.
   *
   * @param record The path, with whatever the caller already observed of it. A
   *   contradiction with that makes the record unstable.
   * @param onInvalid Called when a path could not be observed at all.
   * @param operations Filesystem operations that replace `node:fs`.
   * @returns The NDJSON lines, the requested path's own first.
   * @evidence contracts/common.md#principled-implementation Takes metadata, content and realpath observations for the requested path and any symbolic-link ancestors, marking unstable on any contradiction or read-window movement.
   * @evidence contracts/common.md#clear-and-simple-design One operation inspects, brackets and serializes a path, and repeats that for each linked ancestor.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A path that moved between the two readings is reported without proof instead of being read again.
   * @evidence contracts/common.md#meaningful-documentation States the contradiction rule, the failure callback and the order of the lines.
   * @evidence contracts/portability.md#os-neutral-implementation Uses native path resolution, bigint lstat/stat and native realpath.
   * @evidence contracts/performance.md#efficient-algorithms An absent path is inspected once and not read; an existing one is inspected twice around one read and one realpath, and one linear walk covers the lexical ancestors.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Single-path observation retains no cache and reuses no prior observations.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a caller-owned array and retains no state or handles.
   */
  export function observe(
    record: InputRecord,
    onInvalid?: () => void,
    operations: Partial<FilesystemOperations> = {},
  ): string[] {
    const ops: FilesystemOperations = { ...DEFAULT_FS, ...operations };
    const lines: string[] = [];
    const push = (input: InputRecord, before?: Inspection): void => {
      const line = observeOnce(ops, input, before);
      if (line === undefined) onInvalid?.();
      else lines.push(line);
    };
    const resolved = path.resolve(record.resolved);
    push(record);
    let current = path.parse(resolved).root;
    for (const segment of path
      .relative(current, resolved)
      .split(path.sep)
      .slice(0, -1)) {
      if (segment === "") continue;
      current = path.join(current, segment);
      const ancestor = inspect(ops, current);
      if (ancestor.kind === "missing") break;
      if (ancestor.link) push({ resolved: current }, ancestor);
    }
    return lines;
  }

  function inspect(ops: FilesystemOperations, target: string): Inspection {
    let link: fs.BigIntStats | undefined;
    try {
      link = ops.lstatSync(target, { bigint: true });
      const reached = link.isSymbolicLink()
        ? ops.statSync(target, { bigint: true })
        : link;
      return {
        kind: reached.isFile()
          ? "file"
          : reached.isDirectory()
            ? "directory"
            : "other",
        link: reached !== link,
        metadata: metadataOf(link, reached),
      };
    } catch (error) {
      return link === undefined && RuntimeFilesystem.isMissingPathError(error)
        ? { kind: "missing" }
        : { kind: "other", link: link !== undefined };
    }
  }

  /** The metadata that proves a path is absent: its nearest existing ancestor's. */
  function absenceSignature(
    ops: FilesystemOperations,
    file: string,
  ): string | undefined {
    for (let directory = path.dirname(file); ; ) {
      const seen = inspect(ops, directory);
      if (seen.kind !== "missing")
        return seen.metadata === undefined
          ? undefined
          : `${path.relative(directory, file)}:${seen.metadata}`;
      const parent = path.dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  }

  function observeOnce(
    ops: FilesystemOperations,
    record: InputRecord,
    before?: Inspection,
  ): string | undefined {
    try {
      const requested = path.resolve(record.resolved);
      const seen = before ?? inspect(ops, requested);
      let hash: string | null = null;
      let realpath: string | null = null;
      let signature: string | undefined;
      if (seen.kind === "missing") signature = absenceSignature(ops, requested);
      else {
        if (seen.metadata !== undefined)
          hash =
            seen.kind === "directory"
              ? DIRECTORY_HASH
              : seen.kind === "file"
                ? contentHash(ops, requested)
                : null;
        realpath = realpathOf(ops, requested);
        if (seen.metadata !== undefined) {
          const after = inspect(ops, requested);
          if (after.kind !== "missing" && after.metadata === seen.metadata)
            signature = `:${seen.metadata}`;
        }
      }
      const unstable =
        record.unstable === true ||
        signature === undefined ||
        (record.hash !== undefined && record.hash !== hash) ||
        (record.realpath !== undefined && record.realpath !== realpath) ||
        (record.signature !== undefined && record.signature !== signature);
      // A missing path's signature is its nearest existing ancestor's metadata,
      // so a write anywhere in that ancestor refuses the proof; the trace names
      // which observation moved.
      if (unstable)
        E2ETrace.capabilityResolution("plugin-descriptor-input-unstable", {
          resolved: record.resolved,
          recordedSignature: record.signature,
          observedSignature: signature,
          hashChanged: record.hash !== undefined && record.hash !== hash,
        });
      return `${JSON.stringify({
        ...record,
        hash,
        realpath,
        signature: unstable ? undefined : signature,
        unstable: unstable ? true : undefined,
      })}\n`;
    } catch {
      // Dependency reporting is advisory to cache reuse; the selected entry is
      // still retained by the parent if this side channel cannot observe it.
      return undefined;
    }
  }

  function contentHash(ops: FilesystemOperations, file: string): string | null {
    try {
      const content = ops.readFileSync(file);
      return content === undefined
        ? null
        : crypto.createHash("sha256").update(content).digest("hex");
    } catch {
      return null;
    }
  }

  function realpathOf(ops: FilesystemOperations, file: string): string | null {
    try {
      return ops.realpathSyncNative(file);
    } catch {
      return null;
    }
  }

  function metadataOf(link: fs.BigIntStats, target: fs.BigIntStats): string {
    return [
      link.dev,
      link.ino,
      link.mode,
      link.size,
      link.mtimeNs,
      link.ctimeNs,
      target.dev,
      target.ino,
      target.mode,
      target.size,
      target.mtimeNs,
      target.ctimeNs,
    ].join(":");
  }
}
