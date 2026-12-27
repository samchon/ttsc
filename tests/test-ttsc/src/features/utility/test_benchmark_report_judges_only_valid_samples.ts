import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseReport as Report } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseReport.ts";
import type { ITtscBenchmarkPerformanceRelease as Comparison } from "../../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Verifies the table and the verdicts that a comparison prints.
 *
 * 1. Render a slower time, a lower peak and a measure that one version lacks.
 * 2. Render write spans and the process split of an edit peak.
 * 3. Refuse impossible values, spans and a second unit of one measure.
 *
 * @evidence contracts/testing.md#behavioral-verification The production table and collector read authored samples.
 * @evidence contracts/testing.md#independent-expectations Medians and quartiles of three samples are worked out by hand.
 * @evidence contracts/testing.md#distinguishing-cases A missing measurement has no verdict. A span of 30 ms differs from the 20 ms between the medians.
 * @evidence contracts/testing.md#execution-ownership The report is authored in memory. No runner, process or file is used.
 */
export function test_benchmark_report_judges_only_valid_samples(): void {
  const row = (
    name: string,
    unit: Comparison.Unit,
    release: number[],
    candidate: number[],
  ): Comparison.IMeasure => ({ name, unit, samples: { release, candidate } });
  const text = Report.render({
    lane: "watch",
    platform: "linux-x64",
    processors: 4,
    cpuModel: "CPU A",
    release: "0.41.2",
    candidate: "abcdef1234567",
    editPeaks: [
      {
        kind: "plain",
        variant: "candidate",
        phase: "repair",
        total: 4,
        launcher: 1,
        descendants: 3,
        processes: [
          { command: "host", resident: 2, before: 0 },
          { command: "helper", resident: 1 },
        ],
      },
    ],
    measures: [
      {
        // Waits 90, 10 and 90 have a median of 90. The median span is 30.
        ...row("burst", "ms", [100, 110, 120], [150, 160, 170]),
        writeSpans: { release: [10, 100, 30], candidate: [5, 6, 7] },
      },
      row("peak", "MiB", [9], [4]),
      row("edit", "ms", [2, 4], [3, 5]),
      row("idle", "MiB", [2], []),
    ],
  });
  const lines = text.split("\n");
  for (const line of [
    "### watch, linux-x64, 4 processors",
    "Both versions took turns on one machine (CPU A).",
    "| Measure | Unit | ttsc 0.41.2 | abcdef123 | Verdict |",
    "| burst | ms | 110.0 [105.0, 115.0] n=3 (writes 30.0 ms) | 160.0 [155.0, 165.0] n=3 (writes 6.0 ms) | worse |",
    "| peak | MiB | 9.0 [9.0, 9.0] n=1 | 4.0 [4.0, 4.0] n=1 | better |",
    "| edit | ms | 3.0 [2.5, 3.5] n=2 | 4.0 [3.5, 4.5] n=2 | equal |",
    "| idle | MiB | 2.0 [2.0, 2.0] n=1 | none | incomplete |",
    "- host 2.0 MiB (before edits 0.0 MiB)",
    "- helper 1.0 MiB (absent before edits)",
  ])
    assert.ok(lines.includes(line), `${line}\n${text}`);
  assert.match(text, /candidate plain.*repair.*4\.0.*1\.0.*3\.0/);

  const collector = new Report();
  for (const invalid of [-1, NaN, Infinity]) {
    assert.throws(
      () => collector.record("peak", "MiB", "release", invalid),
      /Inconsistent samples for peak/,
    );
    assert.throws(
      () => collector.record("burst", "ms", "candidate", 10, invalid),
      /Inconsistent write spans for burst/,
    );
  }
  assert.throws(
    () => collector.record("burst", "ms", "candidate", 10, 11),
    /Inconsistent write spans/,
  );
  assert.throws(
    () => collector.record("peak", "MiB", "release", 10, 1),
    /Inconsistent write spans/,
  );
  collector.record("burst", "ms", "candidate", 0, 0);
  collector.record("burst", "ms", "candidate", 10, 10);
  assert.throws(
    () => collector.record("burst", "MiB", "release", 10),
    /Inconsistent samples/,
  );
}
