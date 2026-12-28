import assert from "node:assert/strict";
import path from "node:path";

import { TtscBenchmarkPerformanceOption } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceOption.ts";

/**
 * Verifies the performance benchmark turns a folder variable into one absolute
 * path (#3699).
 *
 * 1. Read a relative, an absolute, an empty and a missing value.
 * 2. Name the JSON report beside Markdown reports with other endings.
 *
 * @evidence contracts/testing.md#behavioral-verification Every clone, archive and report of a run lies below the paths that these functions return.
 * @evidence contracts/testing.md#independent-expectations A command line resolves a relative path against its own working directory.
 * @evidence contracts/testing.md#distinguishing-cases An empty value must not select the working directory. A report without `.md` must not be its own JSON report.
 * @evidence contracts/testing.md#execution-ownership The case passes its own variables and touches no file.
 */
export function test_benchmark_folders_resolve_relative_values(): void {
  const { location, reportJson } = TtscBenchmarkPerformanceOption;
  const absolute = path.resolve("elsewhere", "work");
  const fallback = path.resolve("fallback");
  const read = (value?: string) =>
    location("TTSC_BENCH_WORK", fallback, { TTSC_BENCH_WORK: value });
  assert.equal(read("work"), path.join(process.cwd(), "work"));
  assert.equal(read(absolute), absolute);
  assert.equal(read(""), fallback);
  assert.equal(read(), fallback);

  assert.equal(reportJson("/out/report.md"), "/out/report.json");
  assert.equal(reportJson("/out/REPORT.MD"), "/out/REPORT.json");
  assert.equal(reportJson("/out/result"), "/out/result.json");
}
