import assert from "node:assert/strict";

import TtscWebsiteBenchmarkGraphCost from "../../../../../website/src/components/benchmark/graph/TtscWebsiteBenchmarkGraphCost.ts";

/**
 * Verifies the dashboard charges each token of a Codex run once (#3691).
 *
 * 1. Estimate a run of 1,000 input and 100 output tokens, with 200 cached and 40
 *    reasoning tokens among them, at three distinct prices.
 * 2. Estimate a run without these details.
 *
 * @evidence contracts/testing.md#behavioral-verification The dashboard shows the median of these estimates.
 * @evidence contracts/testing.md#independent-expectations 860 tokens at 1 dollar, 200 at 0.001 and 40 at 10 make 1,260.2 dollars.
 * @evidence contracts/testing.md#distinguishing-cases Charging the reasoning at the input price as well adds 40 dollars. A run without details costs all its tokens at the input price.
 * @evidence contracts/testing.md#execution-ownership The case calls the estimate alone and starts no process.
 */
export function test_benchmark_reasoning_costs_once(): void {
  const { estimate } = TtscWebsiteBenchmarkGraphCost;
  const rates = { input: 1_000_000, cachedInput: 1_000, output: 10_000_000 };
  assert.equal(
    estimate({ tokens: 1_100, cached: 200, reasoning: 40 }, rates),
    1_260.2,
  );
  assert.equal(estimate({ tokens: 1_100 }, rates), 1_100);
}
