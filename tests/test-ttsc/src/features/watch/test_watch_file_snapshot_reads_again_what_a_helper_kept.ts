import assert from "node:assert/strict";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import threads, {
  MessageChannel,
  Worker,
  type WorkerOptions,
  receiveMessageOnPort,
} from "node:worker_threads";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { writeStampedFile } from "../../internal/writeStampedFile";

/** How many files a reader claims at once. */
const BATCH = 128;
/** The fewest whole batches that get one helper, and a last batch of five. */
const FILES = 16 * BATCH + 5;

/**
 * Verifies a large watch admission takes each batch a helper returned, and
 * reads each batch a helper claimed and kept.
 *
 * Real helpers race with the caller, so a run in which they come late proves
 * neither rule. A dropped reply wastes their reads, and a batch nobody reads
 * again leaves its files without a stamp to compare an edit with.
 *
 * 1. Let a stand-in claim its batches before the caller and return all, none or
 *    the second, with stamps that no read gives; refuse to start it at last.
 * 2. Let the caller's thread, then the real helper, claim from the second batch
 *    on, and compare its replies.
 *
 * @evidence contracts/testing.md#behavioral-verification The production admission runs whole against a stand-in thread, and the entry it asks for runs in a real one. Stamps and replies show the outcome.
 * @evidence contracts/testing.md#independent-expectations The stand-in's stamps are authored and differ from every file's. Native metadata and a digest of the authored bytes give the others.
 * @evidence contracts/testing.md#distinguishing-cases Returned, kept, mixed and refused batches differ in who reads them, and the last batch is partial. Neighboring files differ, so a shifted batch fails.
 * @evidence contracts/testing.md#execution-ownership The builtin module gets its own Worker and processor count back before the synchronous admission returns to the case. The one real thread ends by itself and is awaited.
 */
export async function test_watch_file_snapshot_reads_again_what_a_helper_kept(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-watch-helpers-");
  const inputs = ["first", "second", "third"].map((name) => {
    const { file, stamp, time } = writeStampedFile(path.join(root, name), name);
    return { file, value: { snapshot: stamp, changedAt: time } };
  });
  // Three files do not divide a batch, so each batch begins with another one.
  const input = (index: number) => inputs[index % inputs.length]!;
  const told = (index: number) => ({
    snapshot: { content: `told ${index}`, fingerprint: "told", owner: "told" },
    changedAt: index,
  });
  const ledger = new TestFailureLedger();

  // 1. A stand-in that has claimed its batches once it is constructed.
  let entry: URL | undefined;
  for (const [name, returned] of [
    ["every batch returned", Array<boolean>(17).fill(true)],
    ["every batch kept", Array<boolean>(17).fill(false)],
    ["the first kept, the second returned", [false, true]],
    ["no thread", undefined],
  ] as const)
    ledger.row(name, () => {
      const started: { url: URL; options: WorkerOptions }[] = [];
      let terminated = 0;
      class Helper {
        constructor(url: URL, options: WorkerOptions) {
          started.push({ url, options });
          if (returned === undefined) throw new Error("no thread");
          const { cursor, port } = options.workerData as WatchFileSnapshot.Work;
          for (const returns of returned) {
            const start = Atomics.add(cursor, 0, BATCH);
            const length = Math.min(BATCH, FILES - start);
            if (returns)
              port.postMessage({
                start,
                values: Array.from({ length }, (_, i) => told(start + i)),
              });
          }
        }
        on(): this {
          return this;
        }
        terminate(): Promise<number> {
          ++terminated;
          return Promise.resolve(1);
        }
      }
      const added = Array.from({ length: FILES }, (_, i): [string, string] => [
        `key ${i}`,
        input(i).file,
      ]);
      const snapshots = new Map<string, WatchFileSnapshot.Stamp>();
      const times = new Map<string, number | undefined>();
      const { Worker: thread } = threads;
      const { availableParallelism } = os;
      try {
        Object.assign(threads, { Worker: Helper });
        // A machine with one processor would start no helper.
        Object.assign(os, { availableParallelism: () => 2 });
        WatchFileSnapshot.seed(added, snapshots, times);
      } finally {
        Object.assign(threads, { Worker: thread });
        Object.assign(os, { availableParallelism });
      }

      assert.equal(started.length, 1, "helpers");
      const { url, options } = started[0]!;
      entry = url;
      // Node starts no thread whose data holds a port it is not given.
      assert.deepEqual(options.transferList, [options.workerData.port]);
      assert.equal(terminated, returned === undefined ? 0 : 1, "terminations");
      assert.equal(snapshots.size, FILES);
      for (const [index, [key]] of added.entries())
        assert.deepEqual(
          { snapshot: snapshots.get(key), changedAt: times.get(key) },
          returned?.[Math.floor(index / BATCH)]
            ? told(index)
            : input(index).value,
          key,
        );
    });

  // 2. The helper itself, whose batches nobody else claims.
  const files = Array.from({ length: 2 * BATCH + 5 }, (_, i) => input(i).file);
  for (const [name, assist] of [
    ["the caller's thread", WatchFileSnapshot.assist],
    [
      "the thread of a helper",
      async (work: WatchFileSnapshot.Work) => {
        assert.ok(entry !== undefined, "the admission named no entry");
        const worker = new Worker(entry, {
          workerData: work,
          transferList: [work.port],
        });
        assert.deepEqual(await once(worker, "exit"), [0]);
      },
    ],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const cursor = new Int32Array(new SharedArrayBuffer(4));
      // The first batch belongs to another reader.
      cursor[0] = BATCH;
      const { port1, port2 } = new MessageChannel();
      try {
        await assist({ files, cursor, port: port2 });
        // The replies lie in the port, whether their thread still runs or not.
        const replies: unknown[] = [];
        for (
          let reply = receiveMessageOnPort(port1);
          reply;
          reply = receiveMessageOnPort(port1)
        )
          replies.push(reply.message);
        assert.deepEqual(
          replies,
          [BATCH, 2 * BATCH].map((start) => ({
            start,
            values: files
              .slice(start, start + BATCH)
              .map((_, i) => input(start + i).value),
          })),
        );
      } finally {
        port1.close();
      }
    });
  ledger.throwIfFailed("The helpers of a watch admission");
}
