import assert from "node:assert/strict";

import { runBenchmarkCommand } from "../../internal/runBenchmarkCommand";

/**
 * Verifies the graph runner takes no question of its operator (#3955).
 *
 * The runner publishes each cell under a family of the prompt manifest. The
 * numbers of another question stood in such a cell.
 *
 * 1. Ask the runner for its projects with a question.
 * 2. Compare the error that the operator reads.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the function that the executable calls, with the arguments that a shell passes.
 * @evidence contracts/testing.md#independent-expectations A cell names a prompt whose text the manifest fixes, so the runner cannot publish another one.
 * @evidence contracts/testing.md#distinguishing-cases `--list` ends the runner before any measurement, so only the option decides the outcome.
 * @evidence contracts/testing.md#execution-ownership The runner runs in a thread with its own arguments and measures nothing.
 */
export async function test_benchmark_runner_asks_only_the_questions_of_the_manifest(): Promise<void> {
  const result = await runBenchmarkCommand(
    new URL(
      "../../../../../benchmarks/graph/src/TtscBenchmarkGraphRunner.ts",
      import.meta.url,
    ),
    "TtscBenchmarkGraphRunner",
    ["--list", "--question=Why?"],
    ["."],
  );
  assert.match(
    result?.error ?? "",
    /^unknown option --question;/,
    "the runner accepted a question that no cell can name",
  );
}
