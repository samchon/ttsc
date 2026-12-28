import assert from "node:assert/strict";

import { analyzeBenchmarkTraces } from "../../internal/analyzeBenchmarkTraces";

/**
 * Verifies the trace analyzer counts one Claude Code response once (#3669).
 *
 * 1. Repeat the usage of a response in the events of its two content blocks.
 * 2. Add a second response and the result with the real output count.
 * 3. Compare the tokens with the sum over the two responses.
 *
 * @evidence contracts/testing.md#behavioral-verification The command reads authored trace files and writes the analysis that a maintainer reads.
 * @evidence contracts/testing.md#independent-expectations The expected sum is written out from the counts that the provider bills for two responses.
 * @evidence contracts/testing.md#distinguishing-cases A count per event, a placeholder output and a lost second response each give another sum.
 * @evidence contracts/testing.md#execution-ownership The analyzer runs in a thread with its own arguments and reads a temporary folder.
 */
export async function test_benchmark_trace_analysis_counts_a_response_once(): Promise<void> {
  const block = (id: string, content: object, input: number) => ({
    type: "assistant",
    message: {
      id,
      content: [content],
      usage: {
        input_tokens: input,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 300,
        output_tokens: 1,
      },
    },
  });
  const { graph } = await analyzeBenchmarkTraces({
    "graph-run-1": [
      block("a", { type: "text", text: "Looking." }, 4_000),
      block("a", { type: "tool_use", name: "Read", input: {} }, 4_000),
      block("b", { type: "text", text: "Done." }, 50_000),
      { type: "result", usage: { input_tokens: 9, output_tokens: 600_000 } },
    ],
  });
  assert.equal(
    graph!.medianTokens,
    4_320 + 50_320 + 600_000,
    "a response counts once for each of its blocks",
  );
}
