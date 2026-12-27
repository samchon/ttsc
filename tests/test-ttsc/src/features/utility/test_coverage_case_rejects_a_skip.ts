import assert from "node:assert/strict";
import { isMainThread } from "node:worker_threads";

import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a skipped measurement cannot count as completed coverage (#3574).
 *
 * 1. Run this export again in an isolated worker that resolves to false.
 * 2. Require the parent to reject that skip by name after the worker exits.
 *
 * @evidence contracts/testing.md#behavioral-verification The real coverage helper loads this module in its worker and awaits the export. The parent checks the rejection from that invocation.
 * @evidence contracts/testing.md#independent-expectations The unit runner defines false as a skip. The outer case has no permitted platform skips and requires a completed measurement.
 * @evidence contracts/testing.md#distinguishing-cases A skip after a successful import and clean exit must fail specifically as a skip. The project selection and watch coverage cases exercise normal completion.
 * @evidence contracts/testing.md#execution-ownership The unit runner invokes this export on the main thread. Only the nested fixture returns false. No compiler or child process runs.
 */
export async function test_coverage_case_rejects_a_skip(): Promise<
  void | false
> {
  if (!isMainThread) return false;
  return assert.rejects(
    runCoverageCase(import.meta.url),
    { message: "test_coverage_case_rejects_a_skip skipped in coverage worker" },
    "isolated worker accepted a skipped case",
  );
}
