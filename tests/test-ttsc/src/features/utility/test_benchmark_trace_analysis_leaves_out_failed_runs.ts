import assert from "node:assert/strict";

import { analyzeBenchmarkTraces } from "../../internal/analyzeBenchmarkTraces";

/**
 * Verifies a failed run does not change the analyzed medians (#3668).
 *
 * 1. Record two good runs and one that failed after a few tokens.
 * 2. Mark the failed run in the report that the harness wrote.
 * 3. Analyze an arm without samples beside it.
 *
 * @evidence contracts/testing.md#behavioral-verification The command reads the report and its traces and writes the medians.
 * @evidence contracts/testing.md#independent-expectations The harness retries and marks a failed run because it measured nothing, so the median lies between the two good runs.
 * @evidence contracts/testing.md#distinguishing-cases The failed run is the cheapest and would move the median. An arm without a verdict keeps every trace.
 * @evidence contracts/testing.md#execution-ownership The analyzer runs in a thread with its own arguments and reads a temporary folder.
 */
export async function test_benchmark_trace_analysis_leaves_out_failed_runs(): Promise<void> {
  const run = (tokens: number) => [
    {
      type: "turn.completed",
      usage: { input_tokens: tokens, output_tokens: 0 },
    },
  ];
  const { baseline, graph } = await analyzeBenchmarkTraces(
    {
      "baseline-run-1": run(100),
      "baseline-run-2": run(300),
      "graph-run-1": run(1_000),
      "graph-run-2": run(10),
      "graph-run-3": run(3_000),
    },
    {
      graph: [
        { run: 1, ok: true, tokens: 1_000 },
        { run: 2, ok: false, tokens: 10 },
        { run: 3, ok: true, tokens: 3_000 },
      ],
    },
  );
  assert.equal(
    graph!.medianTokens,
    2_000,
    "a failed run moves the analyzed median",
  );
  assert.equal(graph!.runs, 3);
  assert.equal(baseline!.medianTokens, 200);
}
