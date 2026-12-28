import assert from "node:assert/strict";

import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/**
 * Verifies the audit counts the reasoning tokens of Codex once (#3691).
 *
 * 1. Audit a run of 1,000 input and 100 output tokens, 40 of them reasoning.
 * 2. Look for a total that no usage report supports.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the audit command, and an operator reads these totals.
 * @evidence contracts/testing.md#independent-expectations Codex counts reasoning inside its output, so the run used 1,100 tokens.
 * @evidence contracts/testing.md#distinguishing-cases Adding the 40 tokens again gives 1,140. The audit still reports the 40 on their own.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary trace and starts no process.
 */
export async function test_benchmark_reasoning_counts_once(): Promise<void> {
  const { usage } = await auditBenchmarkTrace([
    {
      type: "turn.completed",
      usage: {
        input_tokens: 1_000,
        cached_input_tokens: 200,
        output_tokens: 100,
        reasoning_output_tokens: 40,
      },
    },
  ]);
  assert.equal(usage.tokens, 1_100);
  assert.equal(usage.reasoningTokens, 40);
  assert.ok(
    !Object.values(usage).includes(1_140),
    "the audit adds the reasoning tokens again",
  );
}
