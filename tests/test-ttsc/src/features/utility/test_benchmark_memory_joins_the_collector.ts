import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { Worker } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";

/**
 * Verifies one memory collector ends before another turn can start (#3406).
 *
 * 1. Accept a signal and delay the collector's exit across two stop calls.
 * 2. Refuse termination by return value, exception and event.
 * 3. Combine a startup or sampling error with failed cleanup.
 * 4. End a collector independently and fail a worker during termination.
 *
 * @evidence contracts/testing.md#behavioral-verification The follower receives a first table, process events and the results of its own termination requests.
 * @evidence contracts/testing.md#independent-expectations Node's kill result reports signal delivery. Only exit ends the delayed collector. Each error has a distinct identity and the first failure must survive.
 * @evidence contracts/testing.md#distinguishing-cases A pending exit differs from refusal. Duplicate stops must share the result. A collector that already exited needs no signal. The coalesced peak case checks sample contents.
 * @evidence contracts/testing.md#execution-ownership The unit owns the event emitters and pipes. No collector, process or worker starts.
 */
export async function test_benchmark_memory_joins_the_collector(): Promise<void> {
  const open = (signal: () => boolean) => {
    const calls = { kills: 0, unrefs: 0 };
    const child = Object.assign(new EventEmitter(), {
      pid: 17,
      stdout: new PassThrough(),
      kill() {
        ++calls.kills;
        return signal();
      },
      unref() {
        ++calls.unrefs;
      },
    });
    const ready = Memory.ready(child as unknown as ChildProcess);
    const start = () => {
      child.stdout.emit("data", ".\n");
      return ready;
    };
    return { child, calls, ready, start };
  };
  const delayed = open(() => true);
  const memory = await delayed.start();
  memory.follow(1);
  delayed.child.stdout.emit("data", "1 0 1048576 1\n.\n");
  let returned = 0;
  const pending = [memory.stop(), memory.stop()].map((result) =>
    result.then((peak) => {
      ++returned;
      return peak;
    }),
  );
  delayed.child.stdout.emit("end");
  await setImmediate();
  assert.equal(returned, 0, "returned before the collector exited");
  delayed.child.emit("exit", null, "SIGKILL");
  assert.deepEqual(await Promise.all(pending), [1, 1]);
  assert.deepEqual(delayed.calls, { kills: 1, unrefs: 0 });

  const refused = new Error("signal refused");
  for (const mode of ["false", "throw", "event"]) {
    const source = open(() => {
      if (mode === "throw") throw refused;
      return mode === "event";
    });
    const active = await source.start();
    const stopping = active.stop();
    if (mode === "event") source.child.emit("error", refused);
    for (const result of [stopping, active.stop()])
      if (mode === "false")
        await assert.rejects(result, /Cannot stop memory collector/);
      else await assert.rejects(result, (error) => error === refused);
    assert.deepEqual(source.calls, { kills: 1, unrefs: 1 });
    assert.equal(source.child.stdout.destroyed, true);
  }

  const primary = new Error("table unavailable");
  const early = open(() => true);
  early.child.stdout.emit("error", primary);
  let failed = false;
  const startup = assert.rejects(early.ready, (error) => {
    failed = true;
    return error === primary;
  });
  await setImmediate();
  assert.equal(failed, false);
  early.child.emit("exit", null, "SIGKILL");
  await startup;

  for (const before of [true, false]) {
    const source = open(() => {
      throw refused;
    });
    const active = before ? undefined : await source.start();
    source.child.stdout.emit("error", primary);
    await assert.rejects(
      active ? active.stop() : source.ready,
      (error) => error === primary,
    );
    assert.equal(source.calls.kills, 1);
  }
  const gone = open(() => true);
  const active = await gone.start();
  gone.child.emit("exit", 1);
  await assert.rejects(active.stop(), /Memory collector exited/);
  assert.equal(gone.calls.kills, 0);

  for (const before of [true, false]) {
    const worker = Object.assign(new EventEmitter(), {
      terminate: async () => {
        throw refused;
      },
    });
    const ready = Memory.watch(worker as unknown as Worker);
    if (!before) worker.emit("message", { at: 0n, table: [] });
    const running = before ? undefined : await ready;
    worker.emit("error", primary);
    await assert.rejects(
      running ? running.stop() : ready,
      (error) => error === primary,
    );
  }
}
