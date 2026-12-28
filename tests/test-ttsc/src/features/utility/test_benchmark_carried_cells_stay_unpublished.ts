import assert from "node:assert/strict";

import { createBenchmarkReport } from "../../internal/createBenchmarkReport";

/**
 * Verifies a run publishes only the cells that it measured (#3697).
 *
 * 1. Publish three fixtures, and keep a checkpoint of a `--no-website` run with
 *    other samples and a fourth fixture.
 * 2. Continue the checkpoint, measure one fixture and publish.
 * 3. Read the website's report and the run's own checkpoint.
 *
 * @evidence contracts/testing.md#behavioral-verification The service reads and writes the files of a real run.
 * @evidence contracts/testing.md#independent-expectations The README promises that a cell keeps its published value unless this run measured it.
 * @evidence contracts/testing.md#distinguishing-cases The measured fixture changes. The carried ones differ from the website in value, and one is missing there.
 * @evidence contracts/testing.md#execution-ownership The case owns a temporary folder and starts no process. The measured cell is literal.
 */
export function test_benchmark_carried_cells_stay_unpublished(): void {
  const { project, cell, samples, write } = createBenchmarkReport;
  const { service, checkpoint, website } = createBenchmarkReport([
    "vue",
    "zod",
    "rxjs",
    "nestjs",
  ]);
  write(website, "2026-01-01T00:00:00.000Z", {
    vue: [cell("vue", 100)],
    zod: [cell("zod", 200)],
    rxjs: [cell("rxjs", 300)],
  });
  const local = "2026-02-01T00:00:00.000Z";
  write(checkpoint, local, {
    vue: [cell("vue", 111, local)],
    zod: [cell("zod", 222, local)],
    rxjs: [cell("rxjs", 333, local)],
    nestjs: [cell("nestjs", 444, local)],
  });

  const report = service.create([project("vue")]);
  service.ensureProject(report, project("vue")).measurements = [
    cell("vue", 1, new Date().toISOString()),
  ];
  service.write(report, { publishWebsite: true });

  assert.deepEqual(
    samples(website),
    { vue: 1, zod: 200, rxjs: 300 },
    "the run published cells that it did not measure",
  );
  assert.deepEqual(samples(checkpoint), {
    vue: 1,
    zod: 222,
    rxjs: 333,
    nestjs: 444,
  });
}
