import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EvidenceBenchmarkInspection } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkInspection.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an inspection that decides nothing still states its cost (#3677).
 *
 * 1. Let the inspecting process fail, time out or end without a decision.
 * 2. Spoil one of two usage reports, or report no usage.
 * 3. Accept a decision and read the same cost from it.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner passes the streams of the process and records what this function returns.
 * @evidence contracts/testing.md#independent-expectations The account paid for every reported turn, whatever the inspection decided. The expected counters are the reported ones.
 * @evidence contracts/testing.md#distinguishing-cases Each failure has its own cause and message, and the same usage as the accepted decision. Only the accepted one carries a verdict.
 * @evidence contracts/testing.md#execution-ownership The case writes the streams into a temporary run and starts no inspection.
 */
export function test_benchmark_failed_inspections_keep_their_tokens(): void {
  const runRoot = TestProject.tmpdir("run-");
  fs.mkdirSync(path.join(runRoot, EvidenceBenchmarkInspection.DIRECTORY));
  const messageFile = path.join(runRoot, "message.json");
  const request: EvidenceBenchmarkInspection.IRequest = {
    prompt: "",
    arguments: [],
    cwd: runRoot,
    prefix: "00-review-1",
    messageFile,
    stageLogRelativePath: "review.log",
  };
  const turn = {
    type: "turn.completed",
    usage: {
      input_tokens: 90,
      cached_input_tokens: 40,
      cache_write_input_tokens: 5,
      output_tokens: 10,
      reasoning_output_tokens: 3,
    },
  };
  const spent = {
    totalTokens: 100,
    inputTokens: 90,
    cachedInputTokens: 40,
    cacheWriteInputTokens: 5,
    outputTokens: 10,
    reasoningOutputTokens: 3,
  };
  const complete = (
    ending: Partial<EvidenceBenchmarkInspection.IProcess>,
    events: object[] = [turn],
  ) =>
    EvidenceBenchmarkInspection.complete({
      runRoot,
      request,
      stdout: [{ type: "thread.started", thread_id: "judge" }, ...events]
        .map((event) => JSON.stringify(event))
        .join("\n"),
      stderr: "",
      exitCode: 0,
      signal: null,
      ...ending,
    });

  for (const [ending, events, failure] of [
    [{ exitCode: 1 }, [turn], /exited with code 1/],
    [{ exitCode: null, signal: "SIGKILL" }, [turn], /signal SIGKILL/],
    [{ exitCode: null, failure: "too slow" }, [turn], /^too slow$/],
    [{}, [turn, { type: "turn.failed", error: "limit" }], /turn failed: "lim/],
    [{}, [turn, { type: "turn.completed", usage: {} }], /missing or invalid/],
    [{}, [turn], /wrote no final decision/],
  ] as const) {
    const result = complete(ending, [...events]);
    assert.match(result.failure ?? "", failure);
    assert.deepEqual(result.tokenUsage, spent, "a failure hides its tokens");
    assert.equal(result.threadId, "judge");
    assert.equal(result.submitted, undefined);
  }
  const silent = complete({ exitCode: 1 }, []);
  assert.equal(silent.tokenUsage.totalTokens, 0);

  fs.writeFileSync(
    messageFile,
    JSON.stringify({ decision: "pass", rationale: "Read in full." }),
  );
  assert.match(complete({}, []).failure ?? "", /no native token usage/);
  const accepted = complete({});
  assert.equal(accepted.failure, undefined);
  assert.deepEqual(accepted.tokenUsage, spent);
  assert.deepEqual(JSON.parse(String(accepted.submitted)), {
    decision: "pass",
    rationale: "Read in full.",
  });
}
