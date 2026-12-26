import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers/promises";
import type { Worker } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies a silent memory reader cannot hold a release run open (#3419).
 *
 * 1. Leave a pipe open before its first table and during an idle read.
 * 2. Delay worker startup, send stale samples and stall termination.
 * 3. Complete a fresh reading and check that no deadline survives.
 *
 * @evidence contracts/testing.md#behavioral-verification The memory follower receives partial tables, timed worker deliveries and termination replies through its normal handlers.
 * @evidence contracts/testing.md#independent-expectations Startup and each reading have a 20 second budget. Two deliveries qualify when the last table is fresh. A stalled cleanup must preserve the first failure.
 * @evidence contracts/testing.md#distinguishing-cases Silence, partial data and two stale samples all fail. A stale sample followed by a fresh one succeeds. A delayed worker stop can fail alone or follow a failed read. The collector shutdown case covers signal refusal.
 * @evidence contracts/testing.md#execution-ownership The unit owns event emitters, a pipe and the worker clock. The timer guard expires deadlines without starting a collector or waiting for real time.
 */
export async function test_benchmark_memory_bounds_silent_readers(): Promise<void> {
  const startup = /Memory sampler startup timed out/;
  const reading = /Memory sampler reading timed out/;
  for (const before of [true, false]) {
    let kills = 0;
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      kill(): boolean {
        ++kills;
        return child.emit("exit", 0);
      },
    });
    const ready = Memory.ready(child as unknown as ChildProcess);
    if (before) {
      assert.deepEqual(
        expireAllTimers(),
        [20_000],
        "collector startup had no deadline",
      );
      await assert.rejects(ready, startup);
    } else {
      child.stdout.emit("data", ".\n");
      const sampler = await ready;
      sampler.follow(1);
      assert.deepEqual(expireAllTimers(), []);
      const pending = sampler.now();
      child.stdout.emit("data", "1 0 1048576 1\n.\n1 0 1048576 1\n");
      await expireTimer(20_000);
      await expireTimer(5);
      await assert.rejects(pending, reading);
      await assert.rejects(sampler.stop(), reading);
    }
    assert.equal(kills, 1);
    assert.deepEqual(expireAllTimers(), []);
  }

  for (const mode of ["startup", "stale", "stop", "fresh"]) {
    let clock = 1n;
    let stops = 0;
    let detached = 0;
    const worker = Object.assign(new EventEmitter(), {
      terminate() {
        ++stops;
        return mode === "fresh"
          ? Promise.resolve(0)
          : new Promise<number>(() => {});
      },
      unref() {
        ++detached;
      },
    });
    const send = (at: bigint) =>
      worker.emit("message", {
        at,
        table: [{ pid: 1, parent: 0, started: 1, resident: 8 }],
      });
    const ready = Memory.watch(worker as unknown as Worker, () => clock);
    if (mode === "startup") {
      assert.deepEqual(expireAllTimers(), [20_000]);
      await setImmediate();
      assert.deepEqual(expireAllTimers(), [20_000]);
      await assert.rejects(ready, startup);
    } else {
      send(clock);
      const sampler = await ready;
      sampler.follow(1);
      clock = 2n;
      assert.deepEqual(expireAllTimers(), []);
      if (mode !== "stop") {
        const pending = sampler.idle();
        send(1n);
        send(mode === "fresh" ? clock : 1n);
        if (mode === "stale") await expireTimer(20_000);
        await expireTimer(5);
        if (mode === "stale") await assert.rejects(pending, reading);
        else assert.equal((await pending)?.total, 8);
        assert.deepEqual(expireAllTimers(), []);
      }
      const stopped = sampler.stop();
      if (mode === "fresh") assert.equal(await stopped, 8);
      else {
        assert.deepEqual(expireAllTimers(), [20_000]);
        await assert.rejects(
          stopped,
          mode === "stale" ? reading : /Memory sampler stop timed out/,
        );
      }
    }
    assert.equal(stops, 1);
    assert.equal(detached, mode === "fresh" ? 0 : 1);
    assert.deepEqual(expireAllTimers(), []);
  }
}
