import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies delayed samples retain the phase and peak of their collection.
 *
 * 1. Start with a baseline and delay a sample across the reset.
 * 2. Deliver a peak and a smaller sample after the writer has moved on.
 * 3. Read the smaller idle process table independently of the edit peak.
 * 4. Check that shutdown joins the sampler and reports a failed reader.
 *
 * @evidence contracts/testing.md#behavioral-verification The follower consumes delayed tables through an in-memory event source.
 * @evidence contracts/testing.md#independent-expectations A 10 MiB launcher and 80 MiB child peak together during the burst. The same child holds 15 MiB at rest.
 * @evidence contracts/testing.md#distinguishing-cases Delivery time would name the repair. Dropping intermediate samples would miss the peak. A pre-reset reading is larger still.
 * @evidence contracts/testing.md#execution-ownership No worker, operating system query or real clock participates.
 */
export async function test_benchmark_memory_keeps_samples_queued_during_writes(): Promise<void> {
  let clock = 0n;
  const source = () => {
    const stopped = Promise.withResolvers<number>();
    const worker = Object.assign(new EventEmitter(), {
      terminate: () => stopped.promise,
    });
    const ready = Memory.watch(worker as unknown as Worker, () => clock);
    const send = (at: bigint, resident: number) =>
      worker.emit("message", {
        at,
        table: [
          { pid: 1, parent: 0, started: 1, resident: 10 },
          { pid: 2, parent: 1, started: 2, resident },
          { pid: 3, parent: 0, started: 3, resident: 500 },
        ],
      });
    return { ready, send, stopped, worker };
  };
  const sampler = source();
  sampler.send(0n, 0);
  const memory = await sampler.ready;
  memory.follow(1);
  sampler.send(1n, 5);
  clock = 10n;
  memory.reset();
  memory.phase = "burst";
  clock = 30n;
  memory.phase = "repair";
  sampler.send(9n, 100);
  sampler.send(20n, 80);
  sampler.send(31n, 20);
  assert.deepEqual(memory.breakdown, {
    phase: "burst",
    total: 90,
    launcher: 10,
    descendants: 80,
    processes: [{ command: "unknown", resident: 80, before: 5 }],
  });
  const idle = memory.idle();
  sampler.send(32n, 25);
  sampler.send(33n, 15);
  await expireTimer(5);
  assert.deepEqual(await idle, {
    phase: "",
    total: 25,
    launcher: 10,
    descendants: 15,
    processes: [{ command: "unknown", resident: 15, before: 5 }],
  });
  assert.equal(memory.peak, 90);
  let joined = false;
  const stopping = memory.stop().then((peak) => {
    joined = true;
    return peak;
  });
  await Promise.resolve();
  assert.equal(joined, false);
  sampler.stopped.resolve(1);
  assert.equal(await stopping, 90);

  const broken = source();
  const failure = new Error("no process table");
  broken.worker.emit("error", failure);
  broken.stopped.resolve(1);
  await assert.rejects(broken.ready, (error) => error === failure);
}
