import assert from "node:assert/strict";

import { combineEvidenceBenchmarkApiCost } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkDashboard.ts";
import type { ITtscEvidenceBenchmarkApiCost } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkApiCost.ts";

/**
 * Verifies a derived run states what both of its parts replayed (#3674).
 *
 * 1. Price a checkpoint source and the run that continues it.
 * 2. Combine the two prices.
 * 3. Compare every counter with the sum of the parts.
 *
 * @evidence contracts/testing.md#behavioral-verification The dashboard and the report publish the price that this function returns.
 * @evidence contracts/testing.md#independent-expectations Each counter counts events of one part, so the whole run has their sum. The dollars are cents that add without a rest.
 * @evidence contracts/testing.md#distinguishing-cases The parts differ in every counter, so a counter taken from one of them is visible.
 * @evidence contracts/testing.md#execution-ownership The case passes two prices and reads no run.
 */
export function test_benchmark_derived_price_adds_both_parts(): void {
  const price = (
    amountUsd: number,
    requests: number,
    longContextRequests: number,
    replayedUpdates: number,
  ): ITtscEvidenceBenchmarkApiCost => ({
    provider: "openrouter",
    pricingAsOf: "2026-08-01",
    priceSource: "https://openrouter.ai/api/v1/models",
    currency: "USD",
    longContextThresholdTokens: 272_000,
    amountUsd,
    requests,
    shortContextRequests: requests - longContextRequests,
    longContextRequests,
    replayedUpdates,
  });
  assert.deepEqual(
    combineEvidenceBenchmarkApiCost(price(0.1, 5, 1, 3), price(0.2, 9, 2, 4)),
    price(0.3, 14, 3, 7),
  );
}
