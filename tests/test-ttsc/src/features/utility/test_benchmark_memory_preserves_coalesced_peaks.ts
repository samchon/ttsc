import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a collector can send a peak and its successor together (#3259).
 *
 * 1. Deliver two process tables in one chunk after the first reading.
 * 2. Request idle memory while another pair and a partial table arrive.
 * 3. Stop the collector and check failures before and after startup.
 *
 * @evidence contracts/testing.md#behavioral-verification The follower parses collector output and reports its peak, current memory and shutdown result.
 * @evidence contracts/testing.md#independent-expectations The launcher holds 10 MiB. Its child holds 80 MiB at the peak and 3 MiB at rest.
 * @evidence contracts/testing.md#distinguishing-cases The first delivery must produce a reading. Keeping only its last table gives 15 MiB instead of 90. Crediting both tables or an incomplete table would answer before the second poll.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the collector stream, events and timer advances. No process starts.
 */
export async function test_benchmark_memory_preserves_coalesced_peaks(): Promise<void> {
  const open = () => {
    const events = new EventEmitter();
    const child = Object.assign(events, {
      stdout: new PassThrough(),
      kill: () => events.emit("exit", 0),
    });
    const ready = Memory.ready(child as unknown as ChildProcess);
    const send = (chunk: string) => child.stdout.emit("data", chunk);
    return { child, ready, send };
  };
  const table = (mib: number) => `1 0 10485760 1\n2 1 ${mib * 1048576} 2\n.\n`;
  const { child, ready, send } = open();
  send(".\n");
  expireAllTimers();
  const memory = await ready;
  let stopped = false;
  child.once("exit", () => (stopped = true));
  try {
    memory.follow(1);
    send(table(80) + table(5));
    expireAllTimers();
    await waitFor(() => memory.peak !== undefined, "first collector reading", {
      turns: 300,
    });
    assert.equal(memory.peak, 90, "coalesced tables lost the 90 MiB peak");

    memory.reset();
    memory.phase = "burst";
    let answered = false;
    const idle = memory.idle().then((reading) => {
      answered = true;
      return reading;
    });
    send(table(60) + table(4));
    send(table(3).slice(0, -2));
    await expireTimer(5);
    // The first poll must ask again. Expiring a timer releases its wait
    // before the promise resumes, so deliver the terminator at that boundary.
    await expireTimer(5);
    assert.equal(answered, false);
    send(".\n");
    assert.equal((await idle)?.total, 13);
    assert.deepEqual(memory.breakdown, {
      phase: "burst",
      total: 70,
      launcher: 10,
      descendants: 60,
      processes: [{ command: "unknown", resident: 60, before: 5 }],
    });
  } finally {
    const stopping = memory.stop();
    send(table(100));
    expireAllTimers();
    await stopping;
  }
  assert.equal(stopped, true);
  assert.equal(memory.peak, 70);
  const unpiped = Object.assign(new EventEmitter(), {
    stdout: null,
    kill: () => false,
  });
  await assert.rejects(
    Memory.ready(unpiped as unknown as ChildProcess),
    /Memory collector has no output/,
  );
  for (const event of ["end", "close"]) {
    const early = open();
    early.child.stdout.emit(event);
    await assert.rejects(early.ready, /Memory collector output ended/);
  }
  for (const pipe of [false, true]) {
    const early = open();
    const failure = new Error("collector unavailable");
    if (pipe) early.child.stdout.emit("error", failure);
    else early.child.emit("error", failure);
    await assert.rejects(early.ready, (error) => error === failure);
  }
  const late = open();
  late.send(".\n");
  const running = await late.ready;
  running.follow(1);
  const pending = assert.rejects(running.idle(), /Memory collector exited/);
  late.child.emit("exit", 1);
  await expireTimer(5);
  await pending;
  await assert.rejects(running.stop(), /Memory collector exited/);
}
