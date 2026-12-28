// Publish the @ttsc/graph benchmark results into the website.
//
// The three graph benchmarks each write a local, git-ignored report:
//   - bench.ts            -> structural/report.json      (counts + coverage)
//   - agent-ab.ts         -> agent-ab-report.json        (Claude agent-cost A/B)
//   - agent-ab-codex.ts   -> agent-ab-codex-report.json  (codex / GPT agent-cost A/B)
//
// This script folds whichever of those exist into the committed, served
// `website/public/benchmark/graph.json`, the graph sibling of the performance
// dashboard's `performance.json`. Like the performance website merger, it
// merges in place:
// each agent cell is keyed by `TtscBenchmarkGraphWebsiteCell.key` and upserted, so running one
// repo/model at a time accumulates cells across separate quiet-host runs instead
// of clobbering the others. The structural block is replaced whole.
//
// Only raw per-run samples are stored; medians and saved-percentages are left
// for the reader to derive, so the published JSON never carries a derived
// statistic that could drift out of sync with the prose at
// https://ttsc.dev/docs/benchmark#code-graph-mcp.
//
// Usage:
//   pnpm --dir benchmarks/graph run publish
//   pnpm --dir benchmarks/graph run publish -- --from <dir>
//   pnpm --dir benchmarks/graph run publish -- --reset
//   pnpm --dir benchmarks/graph run publish -- --dry-run
//
// A relative --from resolves against the current directory, the same base the
// runners' --out uses. Every source directory must contribute a measurement,
// the defaulted `.work/graph` included; one that contributes none fails before
// the website JSON is written.
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkCommandLine } from "./TtscBenchmarkCommandLine.ts";
import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraphAgentReport } from "./TtscBenchmarkGraphAgentReport.ts";
import { TtscBenchmarkGraphAgentSample } from "./TtscBenchmarkGraphAgentSample.ts";
import { TtscBenchmarkGraphWebsiteCell } from "./TtscBenchmarkGraphWebsiteCell.ts";
import { TtscBenchmarkGraphWebsiteReport } from "./TtscBenchmarkGraphWebsiteReport.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";
import { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/**
 * Publishes graph benchmark reports into the website's accumulated result set.
 *
 * Publication preserves unrelated document blocks and never replaces an
 * existing agent cell with a thinner sample set.
 */
export namespace TtscBenchmarkGraphPublisher {
  const { isRecord } = TtscBenchmarkObject;

  interface IPublisherContext {
    out: TtscBenchmarkGraphWebsiteReport.IDocument;
    repositoryRoot: string;
  }

  interface IStructuralReport extends Record<string, unknown> {
    coverage: number;
    nodes: number;
    project: string;
    totalEdges: number;
  }

  interface ISuiteCell extends Record<string, unknown> {
    report: string;
  }

  interface ISuiteReport extends Record<string, unknown> {
    cells: ISuiteCell[];
  }

  /**
   * Publishes the reports selected by the current process arguments.
   *
   * `entrypointDirectory` must be the directory containing the export-free
   * graph publisher executable. It anchors repository-relative defaults so
   * moving this reusable module does not move reports or website output.
   *
   * @param entrypointDirectory - Absolute directory of the CLI bootstrap.
   */
  export function main(entrypointDirectory: string): void {
    // Resolved from the package rather than counted up from the bootstrap.
    // Counting was correct only while the executables sat one directory deeper,
    // and it failed silently when they moved: every path below stayed a valid
    // string and pointed one level outside the repository.
    const benchmarkRoot: string = TtscBenchmarkConstant.ROOT;
    const repositoryRoot: string = TtscBenchmarkConstant.REPOSITORY_ROOT;
    const websiteJson: string = TtscBenchmarkGraphWebsiteReport.FILE;
    const { flags, lists } = TtscBenchmarkCommandLine.parse(
      process.argv.slice(2),
      {
        flags: ["dry-run", "reset"],
        values: ["from", "source"],
      },
    );
    const reset: boolean = flags.has("--reset");
    const dryRun: boolean = flags.has("--dry-run");
    const sourceDirs: string[] = selectSourceDirs(
      [...(lists.from ?? []), ...(lists.source ?? [])],
      path.join(benchmarkRoot, ".work"),
    );

    const out = TtscBenchmarkGraphWebsiteReport.open(websiteJson, reset);
    const context: IPublisherContext = {
      out,
      repositoryRoot,
    };

    for (const sourceDir of sourceDirs) {
      if (!foldSourceDir(context, sourceDir)) {
        // Publication writes a committed file. A source directory that added
        // nothing is indistinguishable from one whose cells were already
        // present, so accepting it reported a successful publish of nothing -
        // and with `--reset`, which empties the agent block before the first
        // fold, it replaced the served dashboard with an empty one.
        throw new Error(
          `graph benchmark source directory contributed no measurement: ${sourceDir}`,
        );
      }
    }

    if (!dryRun) TtscBenchmarkGraphWebsiteReport.write(websiteJson, out);
    console.log(
      `\n${dryRun ? "Would write" : "Wrote"} ${path.relative(
        repositoryRoot,
        websiteJson,
      )} (${out.agent.cells.length} agent cell(s)).`,
    );
  }

  /**
   * Folds one source directory, reporting whether it carried a measurement.
   *
   * The answer counts measured cells and a structural report, not files that
   * happened to be present: a `report.json` whose sample sets are all empty is
   * a run that measured nothing, and a publish that accepted it would report
   * success for a document it did not add to - which with `--reset`, already
   * emptied before the first fold, is how the served dashboard loses its
   * cells.
   *
   * A cell the publisher measured and then deliberately kept out, because what
   * is already published is thicker, still counts. That skip is the publisher's
   * own rule working, not an empty directory.
   */
  function foldSourceDir(
    context: IPublisherContext,
    sourceDir: string,
  ): boolean {
    const mainReportPath = path.join(sourceDir, "report.json");
    const mainReport = readJson(mainReportPath);
    let folded = false;
    let structuralReport: IStructuralReport | null = null;
    if (mainReport !== null && isSuiteReport(mainReport)) {
      folded = foldSuite(context, mainReport, sourceDir) !== 0;
    } else if (mainReport !== null && isStructuralReport(mainReport)) {
      structuralReport = mainReport;
    } else if (mainReport !== null) {
      throw new TypeError(`invalid graph benchmark report: ${mainReportPath}`);
    }

    const nestedStructuralPath = path.join(
      sourceDir,
      "structural",
      "report.json",
    );
    const nestedStructural = readJson(nestedStructuralPath);
    if (nestedStructural !== null) {
      if (!isStructuralReport(nestedStructural)) {
        throw new TypeError(
          `invalid graph structural report: ${nestedStructuralPath}`,
        );
      }
      if (structuralReport !== null) {
        throw new Error(
          `duplicate graph structural reports: ${mainReportPath}, ${nestedStructuralPath}`,
        );
      }
      structuralReport = nestedStructural;
    }
    if (structuralReport !== null) {
      foldStructural(context, structuralReport);
      folded = true;
    }

    // Agent cells: upsert each available report by harness/tool/repo/model.
    folded =
      foldAgentFile(
        context,
        path.join(sourceDir, "agent-ab-report.json"),
        "claude-code",
      ) || folded;
    folded =
      foldAgentFile(
        context,
        path.join(sourceDir, "agent-ab-codex-report.json"),
        "codex",
      ) || folded;
    return folded;
  }

  function foldStructural(
    context: IPublisherContext,
    structural: IStructuralReport,
  ): void {
    structural.project = structural.project.split(path.sep).join("/");
    context.out.structural = structural;
    console.log(
      `structural: ${structural.nodes} nodes, ${structural.totalEdges} edges, ` +
        `coverage ${(structural.coverage * 100).toFixed(1)}%`,
    );
  }

  /**
   * Folds a suite report, reporting how many of its cells carried a
   * measurement.
   *
   * A cell the publisher considered and deliberately kept out of the document -
   * one thinner than the sample set already published - still counts: the run
   * measured it, and refusing the directory over a policy the publisher applied
   * on purpose would fail a publish for succeeding at its own rule.
   */
  function foldSuite(
    context: IPublisherContext,
    report: ISuiteReport,
    sourceDir: string,
  ): number {
    const seenReports = new Set<string>();
    let measured = 0;
    for (const cell of report.cells) {
      const sourceReportPath = resolveReportPath(cell.report, sourceDir);
      const reportKey = pathIdentity(sourceReportPath);
      if (seenReports.has(reportKey)) {
        throw new Error(`duplicate suite cell report: ${cell.report}`);
      }
      seenReports.add(reportKey);
      if (!fs.existsSync(sourceReportPath)) {
        throw new Error(`missing suite cell report: ${cell.report}`);
      }
      const sourceReport = TtscBenchmarkGraphAgentReport.read(sourceReportPath);
      if (!holdsSamples(sourceReport)) {
        // Named, not dropped in silence. The count below would otherwise be the
        // only trace of a cell the suite listed and that measured nothing, and
        // the difference between the two numbers is what a reader has to
        // explain.
        console.warn(`skip cell with no measured sample: ${sourceReportPath}`);
        continue;
      }
      TtscBenchmarkGraphWebsiteCell.upsert(
        context.out.agent.cells,
        TtscBenchmarkGraphWebsiteCell.of(sourceReport, {
          harness: ITtscBenchmarkGraphWebsiteAgentCell.parseHarness(
            stringValue(cell.harness) ?? "",
          ),
          tool: stringValue(cell.tool),
          toolSetupMs: numberValueOrUndefined(cell.toolSetupMs),
          repo: stringValue(cell.project),
          fixtureBranch: stringValue(cell.branch),
          promptFamily: stringValue(cell.promptFamily),
          model: stringValue(cell.modelVersion) ?? stringValue(cell.model),
        }),
      );
      measured += 1;
    }
    console.log(
      `suite: ${path.relative(context.repositoryRoot, sourceDir)} (${measured} of ${
        report.cells.length
      } cell(s) measured)`,
    );
    return measured;
  }

  /** Folds one agent report, reporting whether it carried a measurement. */
  function foldAgentFile(
    context: IPublisherContext,
    file: string,
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness,
  ): boolean {
    if (!fs.existsSync(file)) return false;
    const report = TtscBenchmarkGraphAgentReport.read(file);
    const measured = holdsSamples(report);
    if (measured) foldAgent(context, report, harness);
    else {
      // Named the way its twin in `foldSuite` names a cell, and named here
      // because this is where the file is: a report that measured nothing is
      // otherwise indistinguishable from one the publisher never looked at,
      // and with several `--from` directories the harness alone does not say
      // which one lost its cell.
      console.warn(`skip report with no measured sample: ${file}`);
    }
    return measured;
  }

  function foldAgent(
    context: IPublisherContext,
    report: ITtscBenchmarkGraphAgentReport,
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness,
  ): void {
    const cell = TtscBenchmarkGraphWebsiteCell.of(report, {
      harness,
      promptFamily: "project-specific",
    });
    TtscBenchmarkGraphWebsiteCell.upsert(context.out.agent.cells, cell);
    console.log(
      `agent: ${harness} / ${cell.tool} / ${cell.repo} / ${cell.promptFamily} / ${
        report.model ?? cell.model
      } (${cell.samples.graph.length} graph runs)`,
    );
  }

  /**
   * Tells whether a report measured anything, and refuses one that lost runs.
   *
   * An arm that was not requested is empty. Any other arm holds every sample it
   * was asked for, and each of them is a measurement.
   */
  function holdsSamples(report: ITtscBenchmarkGraphAgentReport): boolean {
    const expected = report.runs ?? 0;
    for (const arm of ["baseline", "graph"] as const) {
      const samples = report.samples[arm];
      if (!samples.every(TtscBenchmarkGraphAgentSample.isMeasured))
        throw new TypeError(
          `graph agent report contains an invalid ${arm} sample`,
        );
      if (
        Number.isInteger(expected) &&
        expected > 0 &&
        samples.length !== 0 &&
        samples.length !== expected
      )
        throw new TypeError(
          `graph agent report has ${samples.length}/${expected} ${arm} samples`,
        );
    }
    return (
      report.samples.baseline.length !== 0 || report.samples.graph.length !== 0
    );
  }

  function readJson(file: string): unknown | null {
    if (!fs.existsSync(file)) return null;
    return parseJsonFile(file);
  }

  /**
   * Resolves a cell's recorded report path against the report that recorded it,
   * which is `<sourceDir>/report.json`.
   *
   * Both writers record the field absolute, so the relative branch is for a
   * hand-edited or older report. It resolves against the recording report
   * rather than the repository root or the current directory, which is the one
   * base `TtscBenchmarkGraphSuite` and the trace auditor also use, so a
   * relative spelling cannot mean two files depending on which entrypoint reads
   * it.
   */
  function resolveReportPath(reportPath: string, sourceDir: string): string {
    if (!reportPath) return "";
    return path.isAbsolute(reportPath)
      ? reportPath
      : path.resolve(sourceDir, reportPath);
  }

  /**
   * Selects the run directories to fold, defaulting to the package work root.
   *
   * A relative operator-supplied directory resolves against the current
   * directory, the way `--out` on both runners and `--dir` / `--report` /
   * `--out` on the trace auditor already resolve one. Resolving it against the
   * repository root instead made the same relative string name the run
   * directory on the way out and a different, non-existent one on the way in,
   * which is the whole documented parallel-sweep workflow.
   */
  function selectSourceDirs(
    names: readonly string[],
    workRoot: string,
  ): string[] {
    const dirs: string[] = names.map((name) => path.resolve(name));
    const selected = dirs.length > 0 ? dirs : [path.join(workRoot, "graph")];
    const unique = new Set(selected.map(pathIdentity));
    if (unique.size !== selected.length) {
      throw new Error("duplicate graph benchmark source directory");
    }
    return selected;
  }

  function parseJsonFile(file: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    } catch (error) {
      const detail = error instanceof Error ? `: ${error.message}` : "";
      throw new SyntaxError(`invalid JSON in ${file}${detail}`);
    }
  }

  function numberValueOrUndefined(value: unknown): number | undefined {
    return typeof value === "number" ? value : undefined;
  }

  function stringValue(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
  }

  function pathIdentity(value: string): string {
    const normalized = path.normalize(value);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  }

  function isStructuralReport(value: unknown): value is IStructuralReport {
    return (
      isRecord(value) &&
      typeof value.project === "string" &&
      typeof value.nodes === "number" &&
      typeof value.totalEdges === "number" &&
      typeof value.coverage === "number"
    );
  }

  function isSuiteReport(value: unknown): value is ISuiteReport {
    return (
      isRecord(value) &&
      Array.isArray(value.cells) &&
      value.cells.every(
        (cell): cell is ISuiteCell =>
          isRecord(cell) && typeof cell.report === "string",
      )
    );
  }
}
