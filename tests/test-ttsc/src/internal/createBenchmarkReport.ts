import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkPerformanceReport } from "../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReport.ts";
import type { ITtscBenchmarkPerformanceMeasurement } from "../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceMeasurement.ts";
import type { ITtscBenchmarkPerformanceProject } from "../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceProject.ts";
import type { ITtscBenchmarkPerformanceReport } from "../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceReport.ts";
import { TestProject } from "../../../utils/src/TestProject";

/** Report service of the benchmark with its files in a temporary folder. */
export interface IBenchmarkReportFixture {
  service: TtscBenchmarkPerformanceReport;
  checkpoint: string;
  website: string;
}

/**
 * Creates the benchmark's report service for a run without any clone.
 *
 * @param projects Names of the fixtures in the corpus.
 */
export function createBenchmarkReport(
  projects: string[],
): IBenchmarkReportFixture {
  const root = TestProject.tmpdir("report-");
  const checkpoint = path.join(root, "checkpoint.json");
  const website = path.join(root, "website.json");
  const options = {
    checkpointJson: checkpoint,
    legacyTypescriptDisplayVersion: "v6.0.3",
    outputMarkdown: path.join(root, "report.md"),
    projects: projects.map(createBenchmarkReport.project),
    publishWebsite: true,
    reportJson: path.join(root, "report.json"),
    reset: false,
    runs: 1,
    ttscVersion: "1.0.0",
    typescriptGoVersion: "7.0.0",
    warmup: 0,
    websiteJson: website,
    worktree: {
      cloneDirectory: (project: ITtscBenchmarkPerformanceProject) =>
        path.join(root, project.name),
      countSourceFiles: () => 0,
      sourceRoot: () => root,
    },
  } as unknown as TtscBenchmarkPerformanceReport.IOptions;
  return {
    service: new TtscBenchmarkPerformanceReport(options),
    checkpoint,
    website,
  };
}
export namespace createBenchmarkReport {
  /** Describes a fixture of the corpus. */
  export function project(name: string): ITtscBenchmarkPerformanceProject {
    return {
      name,
      repoName: name,
      kind: "library",
    } as unknown as ITtscBenchmarkPerformanceProject;
  }

  /** Describes the `legacy` type-check of a fixture. */
  export function cell(
    project: string,
    sample: number,
    measuredAt?: string,
  ): ITtscBenchmarkPerformanceMeasurement {
    return {
      id: `${project}:legacy:noEmit:multi`,
      branch: "legacy",
      tool: "tsc",
      op: "noEmit",
      threading: "multi",
      samples: [sample],
      ...(measuredAt === undefined ? {} : { measuredAt }),
    };
  }

  /** Writes a complete report that holds the given cells by fixture. */
  export function write(
    file: string,
    date: string,
    cells: Record<string, ITtscBenchmarkPerformanceMeasurement[]>,
  ): void {
    const report: ITtscBenchmarkPerformanceReport = {
      date,
      runs: 1,
      warmup: 0,
      host: {
        os: "Linux",
        kernel: "6",
        cpu: `CPU of ${date}`,
        cores: 8,
        ramGB: 32,
        node: "v24",
        ttsc: "1.0.0",
        typescript: "v6.0.3",
        tsgo: "7.0.0",
      },
      projects: Object.entries(cells).map(([name, measurements]) => ({
        name,
        repo: name,
        kind: "library",
        files: 42,
        typescript: "v5.9.2",
        tsgo: "7.0.0",
        measurements,
      })),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(report));
  }

  /** Reads the first sample of every cell by its fixture. */
  export function samples(file: string): Record<string, number | undefined> {
    return Object.fromEntries(
      read(file).projects.map((project) => [
        project.name,
        project.measurements[0]?.samples[0],
      ]),
    );
  }

  /** Reads a report file. */
  export function read(file: string): ITtscBenchmarkPerformanceReport {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  }
}
