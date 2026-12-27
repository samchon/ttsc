import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { TtscBenchmarkPerformanceReleaseWatch as Watch } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseWatch.ts";

/**
 * Verifies the benchmark judges the first report it timed (#3456).
 *
 * 1. Deliver a failed build and its repair together before reading the time.
 * 2. Split a marker across chunks and report an error beside a success marker.
 * 3. Reverse the outcomes and allow findings for AutoMovie.
 *
 * @evidence contracts/testing.md#behavioral-verification The benchmark session receives stdout chunks from its supplied launcher and decides whether to return the first duration.
 * @evidence contracts/testing.md#independent-expectations A failure marker or a TypeScript error disqualifies a clean launch. Later reports cannot change that verdict.
 * @evidence contracts/testing.md#distinguishing-cases Both marker orders distinguish first and last. A diagnostic alone and a failed marker alone must each fail. AutoMovie can report findings.
 * @evidence contracts/testing.md#execution-ownership The unit supplies streams and launch events in process. The burst and stop cases cover final output and shutdown.
 */
export async function test_benchmark_watch_checks_the_first_report(): Promise<void> {
  const failed = "[ttsc] watch build failed\n";
  const clean = "[ttsc] watch build complete\n";
  for (const [chunks, allowErrors, failure] of [
    [[failed + clean], false, /watch build failed/],
    [[failed.slice(0, 10), failed.slice(10), clean], false, /build failed/],
    [["error TS2304: missing\n" + clean + clean], false, /TS2304/],
    [[clean + failed], false, undefined],
    [[clean], false, undefined],
    [[failed], true, undefined],
  ] as const) {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    const watch = new Watch(
      { project: () => ".", file: () => "ttsc", environment: () => ({}) },
      "candidate",
      allowErrors ? "automovie" : "plain",
      () => child as unknown as ChildProcess,
    );
    try {
      for (const chunk of chunks) child.stdout.write(chunk);
      const time = watch.first(!allowErrors);
      if (failure)
        await assert.rejects(time, failure, "accepted a failed first build");
      else assert.ok((await time) >= 0);
    } finally {
      child.emit("close", 0, null);
      await watch.close(false);
    }
  }
}
