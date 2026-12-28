import assert from "node:assert/strict";

import { createBenchmarkReport } from "../../internal/createBenchmarkReport";

/**
 * Verifies a run keeps the fixture metadata that it cannot read (#3698).
 *
 * 1. Publish a report with file counts and TypeScript versions.
 * 2. Continue it without any clone, as `--ttsc-build-only` lacks the legacy one.
 * 3. Create the first report of a fixture that nobody published.
 *
 * @evidence contracts/testing.md#behavioral-verification The benchmark writes this report to its checkpoint and to the website.
 * @evidence contracts/testing.md#independent-expectations The published row says 42 files and v5.9.2, and its host says v6.0.3.
 * @evidence contracts/testing.md#distinguishing-cases The published fixture keeps its values. The new one has none, so it must stay unknown.
 * @evidence contracts/testing.md#execution-ownership The case owns a temporary folder without a clone and starts no process.
 */
export function test_benchmark_fixture_metadata_survives_targeted_runs(): void {
  const { project, cell, write } = createBenchmarkReport;
  const { service, website } = createBenchmarkReport(["vue", "zod"]);
  write(website, "2026-01-01T00:00:00.000Z", { vue: [cell("vue", 100)] });

  const report = service.create([project("vue"), project("zod")]);
  assert.deepEqual(
    report.projects.map(({ name, files, typescript }) => ({
      name,
      files,
      typescript,
    })),
    [
      { name: "vue", files: 42, typescript: "v5.9.2" },
      { name: "zod", files: 0, typescript: "unknown" },
    ],
    "the run forgot the published metadata",
  );
  assert.equal(report.host.typescript, "v6.0.3");
}
