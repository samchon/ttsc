import assert from "node:assert/strict";

import { TtscBenchmarkGraphAgentSample } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentSample.ts";
import type { ITtscBenchmarkAgentSample } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkAgentSample.ts";

/**
 * Verifies a harness median holds measured samples only (#3668).
 *
 * 1. Mix good samples with a cheap failed one and one without tokens.
 * 2. Take the median of tokens and of a metric that a sample may lack.
 * 3. Take the median of an arm that measured nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Both agent harnesses print and report the medians of this function.
 * @evidence contracts/testing.md#independent-expectations The harness retries a sample that failed or has no tokens, so neither is a measurement.
 * @evidence contracts/testing.md#distinguishing-cases Each excluded sample would move the median by itself. An absent cost counts as zero, and an empty arm answers zero.
 * @evidence contracts/testing.md#execution-ownership The case passes authored samples and starts no agent.
 */
export function test_benchmark_agent_medians_leave_out_failed_samples(): void {
  const sample = (
    ok: boolean,
    tokens: number,
    cost?: number,
  ): ITtscBenchmarkAgentSample => ({
    ok,
    tokens,
    ...(cost === undefined ? {} : { cost }),
    tools: 0,
    shell: 0,
    web: 0,
    graph: 0,
    shellCommands: [],
    durMs: 0,
    answer: "",
    error: "",
  });
  const failed = sample(false, 10, 9);
  const overloaded = sample(true, 0, 9);
  const good = [sample(true, 1_000, 2), sample(true, 3_000)];
  for (const excluded of [[failed], [overloaded], [failed, overloaded]]) {
    const samples = [...excluded, ...good];
    assert.equal(
      TtscBenchmarkGraphAgentSample.median(samples, "tokens"),
      2_000,
    );
    assert.equal(TtscBenchmarkGraphAgentSample.median(samples, "cost"), 1);
  }
  assert.equal(TtscBenchmarkGraphAgentSample.median([failed], "tokens"), 0);
}
