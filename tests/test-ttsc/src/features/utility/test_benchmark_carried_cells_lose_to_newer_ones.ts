import assert from "node:assert/strict";
import path from "node:path";

import { TtscBenchmarkPerformanceWebsiteMerger } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceWebsiteMerger.ts";
import { TestProject } from "../../../../utils/src/TestProject";
import { createBenchmarkReport } from "../../internal/createBenchmarkReport";

/**
 * Verifies a merge keeps the newest measurement of each cell (#3697).
 *
 * 1. Publish two fixtures.
 * 2. Measure each of them in a report that also carries the other one as it was
 *    published. A third, later report measures nothing.
 * 3. Merge the three reports and read the result. More arguments stand behind the
 *    two paths, which release 0.41.2 ignored.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs the merge command on report files, as a publication does.
 * @evidence contracts/testing.md#independent-expectations Each fixture has one new sample, and the host belongs to the last report that contributed one.
 * @evidence contracts/testing.md#distinguishing-cases The report merged last carries the old cell of the first. The report without a measurement has the latest date.
 * @evidence contracts/testing.md#execution-ownership The case owns a temporary folder and starts no process.
 */
export async function test_benchmark_carried_cells_lose_to_newer_ones(): Promise<void> {
  const { cell, read, samples, write } = createBenchmarkReport;
  const root = TestProject.tmpdir("merge-");
  const website = path.join(root, "website.json");
  const partial = (name: string) =>
    path.join(root, "partials", name, "report.json");
  const published = { vue: cell("vue", 100), zod: cell("zod", 200) };
  write(website, "2026-01-01T00:00:00.000Z", {
    vue: [published.vue],
    zod: [published.zod],
  });
  write(partial("a"), "2026-02-01T00:00:00.000Z", {
    vue: [cell("vue", 1, "2026-02-01T00:01:00.000Z")],
    zod: [published.zod],
  });
  write(partial("b"), "2026-02-02T00:00:00.000Z", {
    vue: [published.vue],
    zod: [cell("zod", 2, "2026-02-02T00:01:00.000Z")],
  });
  write(partial("c"), "2026-02-03T00:00:00.000Z", {
    vue: [published.vue],
    zod: [published.zod],
  });

  await TtscBenchmarkPerformanceWebsiteMerger.main([
    path.join(root, "partials"),
    website,
    "--fast",
    "more",
  ]);
  assert.deepEqual(
    samples(website),
    { vue: 1, zod: 2 },
    "a carried cell replaced a newer one",
  );
  assert.equal(read(website).date, "2026-02-02T00:00:00.000Z");
  assert.equal(read(website).host.cpu, "CPU of 2026-02-02T00:00:00.000Z");
}
