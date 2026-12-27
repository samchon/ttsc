import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies a queued watch peak survives the wait for idle (#3535).
 *
 * 1. Deliver a first build maximum started exactly at the cutoff.
 * 2. Close edits at 30 and deliver tables started at 29 and 31.
 * 3. Check both peaks, the edit process split and fresh idle readings.
 * 4. Refuse settlement before the sampler starts a fresh read.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch follower receives ordered worker messages during settlement and after the idle request.
 * @evidence contracts/testing.md#independent-expectations The 10 MiB launcher and 80 MiB child total 90 MiB within each window. The 120 MiB table starts too late. The child holds 5 MiB before edits.
 * @evidence contracts/testing.md#distinguishing-cases The build includes the endpoint. Edits reopen the window and exclude a higher reading one tick late. Failed settlement must propagate without polling. The silent reader case owns timeout failures.
 * @evidence contracts/testing.md#execution-ownership This unit supplies an event emitter, a monotonic clock and settlement promises. The timer guard advances the idle poll without starting a worker.
 */
export async function test_benchmark_memory_closes_watch_peaks_by_collection_time(): Promise<void> {
  let clock = 0n;
  const worker = Object.assign(new EventEmitter(), {
    terminate: async () => 0,
  });
  const ready = Memory.watch(worker as unknown as Worker, () => clock);
  const send = (at: bigint, resident: number) =>
    worker.emit("message", {
      at,
      table: [
        { pid: 1, parent: 0, started: 1, resident: 10 },
        { pid: 2, parent: 1, started: 2, command: "compiler", resident },
      ],
    });
  send(0n, 0);
  const memory = await ready;
  const close: (settle: () => Promise<void>) => ReturnType<Memory["idle"]> =
    memory.idle.bind(memory);
  const measure = async (end: bigint, peak: bigint) => {
    clock = end;
    const settled = Promise.withResolvers<void>();
    const idle = close(() => settled.promise);
    clock += 3n;
    send(peak, 80);
    send(end + 1n, 110);
    settled.resolve();
    await Promise.resolve();
    send(++clock, 7);
    send(++clock, 5);
    await expireTimer(5);
    const reading = await idle;
    assert.equal(memory.peak, 90, "expected the queued 90 MiB watch peak");
    assert.equal(reading?.total, 15);
  };
  try {
    memory.follow(1);
    send(++clock, 10);
    await measure(10n, 10n);
    assert.deepEqual(memory.breakdown, {
      phase: "",
      total: 90,
      launcher: 10,
      descendants: 80,
    });
    memory.reset();
    memory.phase = "last edit";
    await measure(30n, 29n);
    assert.deepEqual(memory.breakdown, {
      phase: "last edit",
      total: 90,
      launcher: 10,
      descendants: 80,
      processes: [{ command: "compiler", resident: 80, before: 5 }],
    });
    memory.reset();
    const failure = new Error("settlement failed");
    await assert.rejects(
      close(() => Promise.reject(failure)),
      (error) => error === failure,
    );
    assert.deepEqual(expireAllTimers(), []);
  } finally {
    await memory.stop();
  }
}
