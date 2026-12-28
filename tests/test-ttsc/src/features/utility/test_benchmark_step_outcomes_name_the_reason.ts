import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceProcess } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceProcess.ts";

/**
 * Verifies the console says why a benchmark step failed (#3696).
 *
 * 1. Describe a child that ended with a status.
 * 2. Describe one that a signal ended, and one that never started.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner prints this text for each failed step, warmup and setup command.
 * @evidence contracts/testing.md#independent-expectations Node.js reports a refused start as an error and an ended child as a signal, both without a status.
 * @evidence contracts/testing.md#distinguishing-cases The last two have the same status, `null`, and need different texts. A refused start with a signal still names its error.
 * @evidence contracts/testing.md#execution-ownership The case passes literal results and starts no process.
 */
export function test_benchmark_step_outcomes_name_the_reason(): void {
  const outcome = TtscBenchmarkPerformanceProcess.outcome;
  assert.equal(outcome({ status: 2, signal: null }), "exit 2");
  assert.equal(outcome({ status: null, signal: "SIGKILL" }), "signal SIGKILL");
  assert.equal(
    outcome({
      status: null,
      signal: null,
      error: new Error("spawnSync /bin/sh E2BIG"),
    }),
    "spawnSync /bin/sh E2BIG",
  );
  assert.equal(
    outcome({
      status: null,
      signal: "SIGTERM",
      error: new Error("spawnSync /bin/sh ENOBUFS"),
    }),
    "spawnSync /bin/sh ENOBUFS",
    "the limit that ended the child is lost",
  );
}
