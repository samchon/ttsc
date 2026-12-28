import assert from "node:assert/strict";

import { TtscBenchmarkGraphClaudeStream } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphClaudeStream.ts";

/**
 * Verifies a Claude Code sample holds the tokens the provider bills (#3669).
 *
 * 1. Write a response with three content blocks, then a second response.
 * 2. End the stream with a result, without one, or without response ids.
 * 3. Compare the tokens, the tool calls and the answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The harness turns the printed stream into the sample that it publishes.
 * @evidence contracts/testing.md#independent-expectations Claude Code documents that the events of one response share its id and repeat its usage, and that the result holds the final count.
 * @evidence contracts/testing.md#distinguishing-cases The count per event, the placeholder output and the result alone all differ from the expected sum. Without a result only placeholders remain.
 * @evidence contracts/testing.md#execution-ownership The case passes the text to the parser and starts no agent.
 */
export function test_benchmark_claude_usage_counts_each_response_once(): void {
  const event = (id: string | undefined, content: object) => ({
    type: "assistant",
    message: {
      ...(id === undefined ? {} : { id }),
      model: "claude-measured",
      content: [content],
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 1_000,
        cache_creation_input_tokens: 200,
        output_tokens: 3,
      },
    },
  });
  const read = {
    type: "tool_use",
    name: "Read",
    input: { file_path: "src/index.ts" },
  };
  const text = (value: string) => ({ type: "text", text: value });
  const result = {
    type: "result",
    subtype: "success",
    result: "Final.",
    total_cost_usd: 0.5,
    duration_ms: 7,
    usage: { input_tokens: 10, output_tokens: 70_000 },
  };
  const parse = (events: object[]) =>
    TtscBenchmarkGraphClaudeStream.parse(
      events.map((entry) => JSON.stringify(entry)).join("\n"),
    );
  const responses = [
    event("a", text("Reading.")),
    event("a", read),
    event("a", read),
    event("b", text("Partial.")),
  ];

  const whole = parse([...responses, result]);
  assert.equal(whole.tokens, 2 * 1_210 + 70_000);
  assert.deepEqual(
    [whole.ok, whole.tools, whole.reads, whole.cost, whole.durMs],
    [true, 2, 2, 0.5, 7],
  );
  assert.deepEqual(
    [whole.answer, whole.modelVersion],
    ["Final.", "claude-measured"],
  );

  const cut = parse(responses);
  assert.equal(cut.tokens, 2 * 1_213);
  assert.deepEqual([cut.ok, cut.answer], [false, "Partial."]);

  assert.equal(
    parse([event(undefined, read), event(undefined, read), result]).tokens,
    2 * 1_210 + 70_000,
  );
}
