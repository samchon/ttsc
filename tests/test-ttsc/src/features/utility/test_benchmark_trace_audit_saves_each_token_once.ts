import assert from "node:assert/strict";

import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/** A trace without a target, whose answer holds 4,000 characters. */
const call = (from: string): object => ({
  type: "item.completed",
  item: {
    id: from,
    type: "mcp_tool_call",
    tool: "inspect_typescript_graph",
    arguments: { request: { type: "trace", from, maxNodes: 30 } },
    result: "x".repeat(4_000),
    status: "completed",
  },
});
const turn = {
  type: "turn.completed",
  usage: { input_tokens: 9_000, output_tokens: 10 },
};

/**
 * Verifies the audit promises no more savings than the run received (#3692).
 *
 * 1. Audit two different broad traces.
 * 2. Audit the same broad trace twice.
 * 3. Compare both kinds of savings with the received output, in the turn itself
 *    and in the turn that replays it.
 *
 * @evidence contracts/testing.md#behavioral-verification The audit subtracts these numbers from the measured tokens of a run.
 * @evidence contracts/testing.md#independent-expectations A run can save an output token once. The bound comes from the outputs, not from the savings, and 4,000 characters are 1,000 tokens.
 * @evidence contracts/testing.md#distinguishing-cases Two different calls are candidates only. The second of two equal calls is an exact saving, and nothing of it is left as a candidate.
 * @evidence contracts/testing.md#execution-ownership The case owns two temporary traces and starts no process.
 */
export async function test_benchmark_trace_audit_saves_each_token_once(): Promise<void> {
  const audit = async (events: object[]) => {
    const { tools } = await auditBenchmarkTrace([...events, turn, turn]);
    const replay = tools.promptReplayExposure;
    return {
      received: tools.calls.reduce(
        (sum, { estimatedOutputTokens }) => sum + estimatedOutputTokens,
        0,
      ),
      exact: tools.exactAvoidableOutputTokens,
      candidate: tools.candidateOverfetchTokens,
      replayed: replay.allToolOutputPromptReplayTokens,
      replayedExact: replay.exactAvoidablePromptReplayTokens,
      replayedCandidate: replay.candidateOverfetchPromptReplayTokens,
    };
  };
  const different = await audit([call("a"), call("b")]);
  const equal = await audit([call("a"), call("a")]);
  for (const result of [different, equal]) {
    assert.ok(
      result.exact + result.candidate <= result.received,
      "the audit saves more output than the run received",
    );
    assert.ok(
      result.replayedExact + result.replayedCandidate <= result.replayed,
    );
  }
  assert.deepEqual(different, {
    received: 2_000,
    exact: 0,
    candidate: 2_000,
    replayed: 2_000,
    replayedExact: 0,
    replayedCandidate: 2_000,
  });
  assert.deepEqual(equal, {
    received: 2_000,
    exact: 1_000,
    candidate: 1_000,
    replayed: 2_000,
    replayedExact: 1_000,
    replayedCandidate: 1_000,
  });
}
