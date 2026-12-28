import assert from "node:assert/strict";

import { runBenchmarkCommand } from "../../internal/runBenchmarkCommand";

/**
 * Verifies the graph runner offers no daemon mode (#3672).
 *
 * 1. Ask the runner for its projects with the former `--daemon=1`.
 * 2. Compare the error that the operator reads.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the function that the executable calls, with the arguments that a shell passes.
 * @evidence contracts/testing.md#independent-expectations No measured tool has a daemon, so a cell with that label would describe a run that never happened.
 * @evidence contracts/testing.md#distinguishing-cases `--list` ends the runner before any measurement, so only the option decides the outcome.
 * @evidence contracts/testing.md#execution-ownership The runner runs in a thread with its own arguments and measures nothing.
 */
export async function test_benchmark_runner_options_name_no_daemon_mode(): Promise<void> {
  const result = await runBenchmarkCommand(
    new URL(
      "../../../../../benchmarks/graph/src/TtscBenchmarkGraphRunner.ts",
      import.meta.url,
    ),
    "TtscBenchmarkGraphRunner",
    ["--list", "--daemon=1"],
    ["."],
  );
  assert.match(
    result?.error ?? "",
    /^unknown option --daemon;/,
    "the runner accepted a mode that no tool has",
  );
}
