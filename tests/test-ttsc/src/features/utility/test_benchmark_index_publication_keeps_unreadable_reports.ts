import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphIndexTime } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphIndexTime.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an index publication refuses a report that it cannot read (#3694).
 *
 * 1. Read a missing report and a valid one.
 * 2. Read reports with a merge conflict, a truncated end and another JSON value.
 *
 * @evidence contracts/testing.md#behavioral-verification The publication extends the value that this function returns and writes it over the same file.
 * @evidence contracts/testing.md#independent-expectations Only a missing file means that nothing is published yet.
 * @evidence contracts/testing.md#distinguishing-cases `null` is valid JSON without a cell, and the truncated text still shows one.
 * @evidence contracts/testing.md#execution-ownership The case owns a temporary folder. The command itself would time real tools.
 */
export function test_benchmark_index_publication_keeps_unreadable_reports(): void {
  const { readWebsiteReport } = TtscBenchmarkGraphIndexTime;
  const file = path.join(TestProject.tmpdir("graph-report-"), "graph.json");
  assert.equal(readWebsiteReport(file), undefined);

  const report = { schemaVersion: 1, agent: { cells: [{ tool: "baseline" }] } };
  const text = JSON.stringify(report);
  fs.writeFileSync(file, text);
  assert.deepEqual(readWebsiteReport(file), report);

  for (const broken of [
    `<<<<<<< HEAD\n${text}\n=======\n${text}\n>>>>>>> master\n`,
    text.slice(0, -2),
    "null",
    "[]",
  ]) {
    fs.writeFileSync(file, broken);
    assert.throws(
      () => readWebsiteReport(file),
      /invalid graph website report/,
      `accepted as an empty report: ${broken}`,
    );
  }
}
