import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { TtscBenchmarkPerformanceReleaseWatch as Watch } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseWatch.ts";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies a watch request needs one unambiguous build count (#3345).
 *
 * 1. Send two counts for a pending drain and repeat one during its pause.
 * 2. Send stale replies alongside a valid count for the next request.
 * 3. Fail startup without pipes and fail each pipe during settlement.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch session sends each settlement request and consumes launcher events through the same constructor as the benchmark.
 * @evidence contracts/testing.md#independent-expectations One marker cannot satisfy two announced builds. Each active request gets one receipt and an unrelated ID has no authority over it.
 * @evidence contracts/testing.md#distinguishing-cases Replacing a count can wrongly shorten a drain. An identical duplicate during a pause still violates the protocol. Missing pipes differ from a later stream failure.
 * @evidence contracts/testing.md#execution-ownership The unit owns the launcher, local streams and timer advancement. The separate stop case covers shutdown and status matching.
 */
export async function test_benchmark_watch_requires_unique_settlements(): Promise<void> {
  const launch = (child: EventEmitter) =>
    new Watch(
      { project: () => ".", file: () => "ttsc", environment: () => ({}) },
      "candidate",
      "plain",
      () => child as unknown as ChildProcess,
    );
  for (const mode of ["drain", "pause", "valid", "stdout", "stderr"] as const) {
    const child = Object.assign(new EventEmitter(), {
      pid: 1,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      send: (_: unknown, done?: (error: Error | null) => void) => done?.(null),
    });
    const watch = launch(child);
    const ack = (builds: number, id = "settle-1") =>
      child.emit("message", { id, type: "ttsc.watch.settled", builds });
    child.stdout.write("[ttsc] watch build complete\n");
    const pipe = mode === "stdout" || mode === "stderr";
    const pending = watch.settle(mode === "pause" ? 150 : 0);
    const check =
      mode === "valid"
        ? pending
        : assert.rejects(
            pending,
            pipe ? /pipe failed/ : /duplicate watch settlement receipt/,
            "accepted duplicate settlement counts",
          );
    ack(2, "earlier");
    ack(mode === "drain" ? 2 : 1);
    if (mode === "drain") ack(1);
    if (pipe) child[mode].emit("error", new Error("pipe failed"));
    await expireTimer(2);
    if (mode === "pause") {
      // The guard resumes the pause on the next turn after expiry.
      await expireTimer(150);
      ack(1);
    }
    await check;
    if (mode === "valid") {
      const next = watch.settle(0);
      ack(2);
      ack(1, "settle-2");
      await expireTimer(2);
      await next;
    }
    child.emit("close", 0, null);
    await watch.close(false);
  }

  const child = new EventEmitter();
  const watch = launch(child);
  const failure = new Error("EMFILE");
  child.emit("error", failure);
  child.emit("close", null, null);
  await assert.rejects(watch.first(), (error) => error === failure);
  await watch.close(false);
}
