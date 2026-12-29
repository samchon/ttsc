import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { TtscBenchmarkPerformanceReport } from "./TtscBenchmarkPerformanceReport.ts";
import type { ITtscBenchmarkPerformanceMeasurement } from "./structures/ITtscBenchmarkPerformanceMeasurement.ts";
import type { ITtscBenchmarkPerformanceReport } from "./structures/ITtscBenchmarkPerformanceReport.ts";

/**
 * Validates and merges partial performance reports into website publication
 * state without discarding untouched benchmark cells.
 */
export namespace TtscBenchmarkPerformanceWebsiteMerger {
  interface IPartialReport {
    name: string;
    data: ITtscBenchmarkPerformanceReport;
  }

  /**
   * Merges validated reports below one partial root into an existing website
   * report supplied by the CLI.
   *
   * @param arguments_ Partial-report directory and website JSON path. Further
   *   ones are ignored.
   */
  export async function main(arguments_: readonly string[]): Promise<void> {
    const [partialsDir, websiteJsonPath] = arguments_.filter(
      (argument) => argument !== "--",
    );
    if (!partialsDir || !websiteJsonPath) {
      console.error("usage: merge.ts <partials-dir> <website-benchmark.json>");
      process.exitCode = 1;
      return;
    }

    const loadedWebsite =
      TtscBenchmarkPerformanceReport.loadJson(websiteJsonPath);
    if (!TtscBenchmarkPerformanceReport.isReport(loadedWebsite)) {
      throw new Error(
        `[merge] ${websiteJsonPath}: existing website benchmark is invalid`,
      );
    }
    const website: ITtscBenchmarkPerformanceReport = loadedWebsite;

    const partials: IPartialReport[] = [];
    for (const entry of fs.readdirSync(partialsDir, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) continue;
      const reportPath = path.join(partialsDir, entry.name, "report.json");
      if (!fs.existsSync(reportPath)) {
        console.warn(`[merge] ${entry.name}: report.json missing, skipping`);
        continue;
      }
      const data = TtscBenchmarkPerformanceReport.loadJson(reportPath);
      if (!TtscBenchmarkPerformanceReport.isReport(data)) {
        console.warn(`[merge] ${entry.name}: not a valid report, skipping`);
        continue;
      }
      partials.push({ name: entry.name, data });
    }

    // A later report wins the metadata that several reports contribute.
    partials.sort(
      (left, right) => Date.parse(left.data.date) - Date.parse(right.data.date),
    );
    for (const { name, data } of partials) {
      let contributed: boolean = false;
      for (const project of data.projects) {
        const index = website.projects.findIndex(
          (candidate) => candidate.name === project.name,
        );
        const existing = website.projects[index];
        const old = new Map<string, ITtscBenchmarkPerformanceMeasurement>(
          (existing?.measurements ?? []).map((measurement) => [
            measurement.id,
            measurement,
          ]),
        );
        // A partial report also carries the cells that it started from, and
        // those must not return over newer ones (#3697).
        const fresh = project.measurements.filter((measurement) =>
          isNewer(measurement, old.get(measurement.id)),
        );
        if (fresh.length === 0) continue;
        contributed = true;
        for (const measurement of fresh) old.set(measurement.id, measurement);
        const merged: ITtscBenchmarkPerformanceReport.IProject = {
          ...existing,
          ...project,
          measurements: [...old.values()],
        };
        if (existing === undefined) website.projects.push(merged);
        else website.projects[index] = merged;
        console.log(
          `[merge] ${name}: ${project.name} (${fresh.length} fresh, ` +
            `${merged.measurements.length} total)`,
        );
      }
      if (!contributed) {
        console.warn(`[merge] ${name}: no newer measurement, skipping`);
        continue;
      }
      website.date = data.date;
      website.host = data.host;
      website.runs = data.runs;
      website.warmup = data.warmup;
    }

    fs.writeFileSync(websiteJsonPath, `${JSON.stringify(website, null, 2)}\n`);
    console.log(
      `[merge] wrote ${websiteJsonPath} (${website.projects.length} projects)`,
    );
  }

  /**
   * Whether a cell was measured after the one that it would replace.
   *
   * Reports written before cells had a time replace each other as they did.
   */
  function isNewer(
    fresh: ITtscBenchmarkPerformanceMeasurement,
    old: ITtscBenchmarkPerformanceMeasurement | undefined,
  ): boolean {
    if (old === undefined) return true;
    if (fresh.measuredAt === undefined)
      return old.measuredAt === undefined && !isDeepStrictEqual(fresh, old);
    return old.measuredAt === undefined || fresh.measuredAt > old.measuredAt;
  }
}
