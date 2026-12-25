import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseReport as Report } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseReport.ts";
import type { ITtscBenchmarkPerformanceRelease as Comparison } from "../../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Verifies that separate benchmark jobs compare the same work.
 *
 * 1. Reverse the timing and memory rows in the PR report.
 * 2. Omit a peak and change each identity or unit separately.
 *
 * @evidence contracts/testing.md#behavioral-verification The production join feeds the same verdict and table used by the workflow.
 * @evidence contracts/testing.md#independent-expectations Disjoint values place the PR above the baseline for time and below it for memory.
 * @evidence contracts/testing.md#distinguishing-cases A missing measurement has no verdict. A different workload, host shape, revision or unit cannot be joined.
 * @evidence contracts/testing.md#execution-ownership Both reports are authored in memory. No runner, process or network is used.
 */
export function test_benchmark_pairs_only_matching_version_reports(): void {
  const before: Comparison = {
    variant: "release",
    lane: "watch",
    platform: "linux-x64",
    processors: 4,
    release: "0.41.2",
    candidate: "abcdef123",
    editPeaks: [
      {
        kind: "plain",
        variant: "release",
        phase: "first edit",
        total: 9,
        launcher: 9,
        descendants: 0,
      },
    ],
    measures: [
      { name: "edit", unit: "ms", samples: { release: [2], candidate: [] } },
      { name: "peak", unit: "MiB", samples: { release: [9], candidate: [] } },
    ],
  };
  const after: Comparison = {
    ...before,
    variant: "candidate",
    editPeaks: [
      {
        kind: "plain",
        variant: "candidate",
        phase: "repair",
        total: 4,
        launcher: 1,
        descendants: 3,
      },
    ],
    measures: [
      { name: "peak", unit: "MiB", samples: { release: [], candidate: [4] } },
      { name: "edit", unit: "ms", samples: { release: [], candidate: [8] } },
    ],
  };
  const paired = Report.join(before, after);
  assert.deepEqual(paired.editPeaks, [
    ...before.editPeaks!,
    ...after.editPeaks!,
  ]);
  assert.match(Report.render(paired), /candidate.*repair.*4\.0.*1\.0.*3\.0/);
  assert.equal(Report.verdict(paired.measures[0]!), "worse");
  assert.equal(Report.verdict(paired.measures[1]!), "better");
  assert.ok(Report.render(paired).includes("ttsc 0.41.2"));
  assert.deepEqual(before.measures[0]!.samples.candidate, []);
  for (const change of [
    { candidate: "another" },
    { release: "0.41.1" },
    { lane: "launch" },
    { variant: "release" },
    { platform: "linux-arm64" },
    { processors: 2 },
  ] as const)
    assert.throws(() => Report.join(before, { ...after, ...change }));
  const edit = after.measures[1]!;
  const missing = Report.join(before, { ...after, measures: [edit] });
  assert.equal(Report.verdict(missing.measures[1]!), "incomplete");
  const repeated = { ...after, measures: [edit, edit] };
  assert.throws(() => Report.join(before, repeated));
  assert.throws(() =>
    Report.join(before, { ...after, measures: [{ ...edit, unit: "MiB" }] }),
  );
}
