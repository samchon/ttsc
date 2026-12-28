import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { auditBenchmarkTrace } from "../../internal/auditBenchmarkTrace";

/**
 * Verifies the audit stops when its options select nothing or too much (#3693).
 *
 * 1. Audit one cell by its report and by its directory.
 * 2. Select two sources at once, and none.
 * 3. Name a missing baseline, a folder without a cell, and a suite report that
 *    holds only cells of Claude Code.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the command with the arguments of an operator.
 * @evidence contracts/testing.md#independent-expectations The README requires exactly one selection, and an audit of nothing has no result to report.
 * @evidence contracts/testing.md#distinguishing-cases Both single selections succeed on the same files that fail together. The suite report is valid but holds no Codex cell.
 * @evidence contracts/testing.md#execution-ownership The case owns two temporary folders and starts no process.
 */
export async function test_benchmark_trace_audit_needs_a_subject(): Promise<void> {
  const root = TestProject.tmpdir("audit-");
  const report = auditBenchmarkTrace.write(root, []);
  const empty = TestProject.tmpdir("audit-empty-");
  const suite = path.join(empty, "report.json");
  fs.writeFileSync(
    suite,
    JSON.stringify({ cells: [{ harness: "claude-code", report }] }),
  );
  const run = async (...argv: string[]) =>
    (await auditBenchmarkTrace.run(argv))?.error ?? "accepted";

  assert.equal(await run(`--report=${report}`, "--baseline=none"), "accepted");
  assert.equal(await run(`--dir=${root}`, "--baseline=none"), "accepted");
  const missing = path.join(empty, "graph.json");
  for (const [argv, expected] of [
    [[`--dir=${root}`, `--report=${report}`], /--dir and --report/],
    [[], /got none/],
    [[`--report=${report}`, `--baseline=${missing}`], /baseline report/],
    [[`--dir=${empty}`, "--baseline=none"], /no Codex cell to audit/],
    [[`--report=${suite}`, "--baseline=none"], /no Codex cell to audit/],
  ] as const)
    assert.match(
      await run(...argv),
      expected,
      `the audit accepted ${argv.length} option(s) that select no single subject`,
    );
}
