import assert from "node:assert/strict";

import { EvidenceBenchmarkChart } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkChart.ts";
import type { ITtscEvidenceBenchmarkReportCell } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkReport.ts";

/**
 * Verifies the Evidence chart draws a run with more reminders than new runs may
 * have (#3995).
 *
 * 1. Draw a cell whose backend review took five and twelve reminders.
 * 2. Draw a cell with a stage that no run writes.
 *
 * @evidence contracts/testing.md#behavioral-verification The case draws the summary from a report, as the chart command does, and reads the tokens of the drawn segment.
 * @evidence contracts/testing.md#independent-expectations The review spent 30 tokens and its reminders 7 and 5, which are 42 by hand.
 * @evidence contracts/testing.md#distinguishing-cases Five is one more than new runs may have, and twelve has two digits. Reminders count from one, so number zero stays unknown.
 * @evidence contracts/testing.md#execution-ownership The case draws from an authored report and writes no file.
 */
export function test_benchmark_chart_draws_every_supplementation(): void {
  assert.match(
    draw([
      ["backend-review", 30],
      ["backend-remind-5", 7],
      ["backend-remind-12", 5],
    ]),
    /data-phase="backend-review" data-tokens="42"/,
  );
  assert.throws(() => draw([["backend-remind-0", 7]]), {
    message: "Unknown benchmark stage: backend-remind-0",
  });
}

/** Draws one cell that spent `tokens` in each of its stages. */
function draw(stages: [name: string, tokens: number][]): string {
  return EvidenceBenchmarkChart.summary({
    report: {
      generatedAt: "2026-08-01T00:00:00.000Z",
      cells: [
        {
          engine: "codex",
          subject: "shopping",
          arm: "plain",
          model: "gpt-5.6-sol",
          effort: "high",
          status: "completed",
          tokens: 100,
          workElapsedMs: 1_000,
          apiCost: null,
          stages: stages.map(([name, tokens]) => ({
            name,
            tokens,
            elapsedMs: 1,
          })),
        } as Partial<ITtscEvidenceBenchmarkReportCell> as ITtscEvidenceBenchmarkReportCell,
      ],
    },
    coverage: [],
  });
}
