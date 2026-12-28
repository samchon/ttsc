import assert from "node:assert/strict";

import { EvidenceBenchmarkChart } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkChart.ts";

/**
 * Verifies the Evidence chart states what its price covers (#3675).
 *
 * 1. Draw the summary chart of a report.
 * 2. Read the notes that stand below the bars.
 *
 * @evidence contracts/testing.md#behavioral-verification The case reads the drawn image that the website publishes.
 * @evidence contracts/testing.md#independent-expectations The price adds up single requests, and an inspection reports only one sum. So the note must say that the price leaves it out.
 * @evidence contracts/testing.md#distinguishing-cases Tokens and time include the inspections and the price does not. A note that names all three together is wrong.
 * @evidence contracts/testing.md#execution-ownership The case draws from an authored report and writes no file.
 */
export function test_benchmark_chart_price_note_leaves_out_inspections(): void {
  const image = EvidenceBenchmarkChart.summary({
    report: { generatedAt: "2026-08-01T00:00:00.000Z", cells: [] },
    coverage: [],
  });
  assert.match(
    image,
    /Token and time totals include Review inspection\. The API cost does not/,
    "the chart claims a price that it does not hold",
  );
}
