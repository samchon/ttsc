import assert from "node:assert/strict";

import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/** A `details` answer whose source and evidence are most of its text. */
const call = (handle: string): object => ({
  type: "item.completed",
  item: {
    id: handle,
    type: "mcp_tool_call",
    tool: "query",
    arguments: {
      request: {
        type: "details",
        handles: [handle],
        source: true,
        neighbors: true,
      },
    },
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            result: {
              type: "details",
              nodes: [
                {
                  file: "src/app.ts",
                  line: 1,
                  source: "x".repeat(4_000),
                  dependsOn: [
                    {
                      evidence: {
                        file: "src/app.ts",
                        startLine: 1,
                        text: "y".repeat(2_000),
                      },
                    },
                  ],
                  dependedOnBy: [],
                },
              ],
            },
          }),
        },
      ],
    },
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
 * 1. Audit two different calls, whose answers repeat a text of their own source.
 * 2. Audit the same call twice.
 * 3. Compare both kinds of savings with the received output, in the turn itself
 *    and in the turn that replays it.
 *
 * @evidence contracts/testing.md#behavioral-verification The audit subtracts these numbers from the measured tokens of a run.
 * @evidence contracts/testing.md#independent-expectations A run can save an output token once. The bound comes from the outputs, not from the savings.
 * @evidence contracts/testing.md#distinguishing-cases Two different calls keep candidate savings, and the second of two equal calls has none left.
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
      replaySavings:
        replay.exactAvoidablePromptReplayTokens +
        replay.candidateOverfetchPromptReplayTokens,
    };
  };
  const different = await audit([call("a"), call("b")]);
  const equal = await audit([call("a"), call("a")]);
  for (const result of [different, equal]) {
    assert.ok(
      result.exact + result.candidate <= result.received,
      "the audit saves more output than the run received",
    );
    assert.ok(result.replaySavings <= result.replayed);
  }
  // Each answer holds 1,000 tokens of source and 500 of repeated evidence.
  assert.ok(different.exact >= 1_000 && different.exact < 1_100);
  assert.ok(different.candidate >= 2_000 && different.candidate < 2_200);
  assert.equal(equal.candidate, different.candidate / 2);
  assert.ok(equal.exact > different.exact);
}
