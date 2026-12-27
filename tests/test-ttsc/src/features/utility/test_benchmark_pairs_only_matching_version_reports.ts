import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseReport as Report } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseReport.ts";
import type { ITtscBenchmarkPerformanceRelease as Comparison } from "../../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Verifies that separate benchmark jobs compare the same work.
 *
 * 1. Reverse the timing and memory rows in the PR report.
 * 2. Omit a peak and change each identity or unit separately.
 * 3. Pair different processors and write spans with the original timings.
 * 4. Reject invalid samples before and after the JSON round trip.
 * 5. Judge a time and a peak measured on two CPU models, on one model and without
 *    a known model: only the time of two models is marked (#3446).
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
    cpuModels: { release: "CPU A" },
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
    cpuModels: { candidate: "CPU B" },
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
      { name: "peak", unit: "MiB", samples: { release: [], candidate: [4] } },
      { name: "edit", unit: "ms", samples: { release: [], candidate: [8] } },
    ],
  };
  const paired = Report.join(before, after);
  assert.deepEqual(paired.editPeaks, [
    ...before.editPeaks!,
    ...after.editPeaks!,
  ]);
  const rendered = Report.render(paired);
  assert.match(rendered, /candidate.*repair.*4\.0.*1\.0.*3\.0/);
  assert.ok(rendered.includes("host 2.0 MiB (before edits 0.0 MiB)"));
  assert.ok(rendered.includes("helper 1.0 MiB (absent before edits)"));
  assert.equal(Report.verdict(paired.measures[0]!), "worse");
  assert.equal(Report.verdict(paired.measures[1]!), "better");
  assert.ok(rendered.includes("ttsc 0.41.2"));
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

  // Totals 100, 110, 120 and waits 90, 10, 90 have medians 110 and 90.
  // The median write span is 30, not their difference of 20.
  const total: Comparison.IMeasure = {
    name: "burst",
    unit: "ms",
    samples: { release: [100, 110, 120], candidate: [] },
    writeSpans: { release: [10, 100, 30] },
  };
  const slower: Comparison.IMeasure = {
    name: "burst",
    unit: "ms",
    samples: { release: [], candidate: [150, 160, 170] },
    writeSpans: { candidate: [5, 6, 7] },
  };
  const pair = () =>
    Report.join(
      { ...before, measures: [total] },
      { ...after, measures: [slower] },
    );
  const text = Report.render(pair());
  assert.match(text, /release CPU A.*candidate CPU B/);
  assert.match(
    text,
    /110\.0 .*writes 30\.0 ms.*160\.0 .*writes 6\.0 ms.*worse/,
  );
  slower.writeSpans = { candidate: [5, 6] };
  assert.throws(pair, /Inconsistent write spans/);

  const collector = new Report();
  for (const invalid of [-1, NaN, Infinity]) {
    slower.writeSpans = { candidate: [5, invalid, 7] };
    assert.throws(pair, /Inconsistent write spans/, "invalid burst duration");
    assert.throws(() => collector.record("peak", "MiB", "release", invalid));
    assert.throws(() =>
      collector.record("burst", "ms", "candidate", 10, invalid),
    );
    slower.writeSpans = { candidate: [5, 6, 7] };
    slower.samples.candidate[1] = JSON.parse(JSON.stringify(invalid));
    assert.throws(pair, /Inconsistent samples/);
    slower.samples.candidate[1] = 160;
  }
  slower.writeSpans = { candidate: [151, 6, 7] };
  assert.throws(pair, /Inconsistent write spans/);
  assert.throws(() => collector.record("burst", "ms", "candidate", 10, 11));
  assert.throws(() => collector.record("peak", "MiB", "release", 10, 1));
  collector.record("burst", "ms", "candidate", 0, 0);
  collector.record("burst", "ms", "candidate", 10, 10);
  assert.throws(() => collector.record("burst", "MiB", "release", 10));
  slower.writeSpans = { candidate: [0, 160, 7] };
  assert.doesNotThrow(pair);

  for (const [cpu, mark] of [
    ["CPU B", " (other CPU)"],
    ["CPU A", ""],
    [undefined, ""],
  ] as const) {
    const report = Report.join(before, {
      ...after,
      cpuModels: { candidate: cpu },
    });
    const table = Report.render(report);
    assert.ok(
      table.includes(`| worse${mark} |`),
      `a time against ${cpu ?? "an unknown CPU"}`,
    );
    assert.ok(table.includes("| better |"), "a peak depends on no CPU model");
    assert.deepEqual(
      report.measures.map((measure) => Report.comparable(report, measure)),
      [mark === "", true],
    );
  }
}
