import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { Worker } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";
import { TtscBenchmarkPerformanceReleaseWatch as Watch } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseWatch.ts";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies that a surviving helper cannot stand for a running watch (#3257).
 *
 * 1. Follow a launcher through missing rows until it returns.
 * 2. Exclude both processes from a native reading, then reuse the PID.
 * 3. Compare an early exit with a requested stop and failed-turn cleanup.
 *
 * @evidence contracts/testing.md#behavioral-verification The memory follower consumes process tables and the session closes a launcher that records stop messages.
 * @evidence contracts/testing.md#independent-expectations The original pair totals 30 MiB. Without the original launcher the watch reading is missing. Excluding both processes leaves zero.
 * @evidence contracts/testing.md#distinguishing-cases A helper alone, a reused PID and a zero-sized launcher cannot qualify a table. Even a successful exit is premature before a stop.
 * @evidence contracts/testing.md#execution-ownership The unit supplies event sources for the sampler and launcher, with no worker or child process. The timer guard advances each reading.
 */
export async function test_benchmark_memory_requires_the_live_watch_launcher(): Promise<void> {
  const worker = Object.assign(new EventEmitter(), {
    terminate: async () => 0,
  });
  const ready = Memory.watch(worker as unknown as Worker, () => 1n);
  const send = (table: Memory.IProcess[]) =>
    worker.emit("message", { at: 1n, table });
  send([]);
  const memory = await ready;
  const root = { pid: 1, parent: 0, started: 1, resident: 10 };
  const helper = { pid: 2, parent: 1, started: 2, resident: 20 };
  const read = async <T>(pending: Promise<T>, table: Memory.IProcess[]) => {
    send(table);
    send(table);
    await expireTimer(5);
    return pending;
  };
  try {
    memory.follow(root.pid);
    send([root, helper]);
    assert.equal(
      await read(memory.idle(), [helper]),
      undefined,
      "an orphan was counted as a live watch",
    );
    for (const table of [[{ ...root, resident: 0 }, helper], []])
      assert.equal(await read(memory.idle(), table), undefined);
    assert.equal((await read(memory.idle(), [root, helper]))?.total, 30);
    assert.equal(await read(memory.now([1, 2]), [root, helper]), 0);
    const successor = { ...root, started: 3 };
    assert.equal(await read(memory.idle(), [successor, helper]), undefined);
    assert.equal(await read(memory.idle(), [root, helper]), undefined);
  } finally {
    await memory.stop();
  }

  for (const mode of ["early", "requested", "cleanup"]) {
    const messages: unknown[] = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 1,
      connected: true,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
      send(message: unknown, done?: (error: Error | null) => void) {
        messages.push(message);
        done?.(null);
        child.emit("message", {
          id: "stop",
          type: "ttsc.watch.stopped",
          status: 0,
        });
        child.emit("exit", 0, null);
        child.emit("close", 0, null);
      },
    });
    const session = new Watch(
      { project: () => ".", file: () => "ttsc", environment: () => ({}) },
      "candidate",
      "plain",
      () => child as unknown as ChildProcess,
    );
    child.stdout.write("[ttsc] watch build complete\n");
    if (mode !== "requested") {
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
    }
    if (mode === "early")
      await assert.rejects(session.close(), /watch ended before stop/);
    else await session.close(mode === "requested");
    assert.deepEqual(
      messages,
      mode === "requested" ? [{ id: "stop", type: "ttsc.watch.stop" }] : [],
    );
  }
}
