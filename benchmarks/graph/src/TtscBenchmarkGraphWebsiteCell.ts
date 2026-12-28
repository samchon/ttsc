import { TtscBenchmarkGraphAgentModel } from "./TtscBenchmarkGraphAgentModel.ts";
import { TtscBenchmarkGraphAgentSample } from "./TtscBenchmarkGraphAgentSample.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";
import { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Making, identity and replacement of published graph-agent benchmark cells. */
export namespace TtscBenchmarkGraphWebsiteCell {
  /**
   * Makes the cell that an agent report publishes.
   *
   * The program that started the run knows the harness, the comparator and its
   * setup time, so its word goes before the report. The report comes first for
   * everything the harness decided itself. A report that holds the baseline arm
   * alone measured no comparator, whichever one it names.
   */
  export function of(
    report: ITtscBenchmarkGraphAgentReport,
    run: ITtscBenchmarkGraphWebsiteAgentCell.IRun,
  ): ITtscBenchmarkGraphWebsiteAgentCell.IMeasured {
    const samples = TtscBenchmarkGraphAgentSample.publish(report.samples);
    const model = report.modelVersion ?? report.model ?? run.model ?? "unknown";
    const modelVersion =
      TtscBenchmarkGraphAgentModel.versionId(model) ??
      TtscBenchmarkGraphAgentModel.versionId(report.model);
    const baselineOnly =
      samples.baseline.length !== 0 && samples.graph.length === 0;
    const toolSetupMs = run.toolSetupMs ?? report.toolSetupMs;
    const promptFamily = report.promptFamily ?? run.promptFamily;
    const fixtureBranch = report.fixtureBranch ?? run.fixtureBranch;
    return {
      harness: run.harness,
      tool: ITtscBenchmarkGraphWebsiteAgentCell.parseTool(
        baselineOnly ? "baseline" : (run.tool ?? report.tool ?? "ttsc-graph"),
      ),
      ...(toolSetupMs !== undefined ? { toolSetupMs } : {}),
      repo: ITtscBenchmarkGraphWebsiteAgentCell.parseRepo(
        report.repo ?? run.repo ?? "",
      ),
      model: TtscBenchmarkGraphAgentModel.label(run.harness, model),
      ...(modelVersion ? { modelVersion } : {}),
      ...(report.effort ? { effort: report.effort } : {}),
      ...(report.promptId ? { promptId: report.promptId } : {}),
      ...(promptFamily
        ? {
            promptFamily:
              ITtscBenchmarkGraphWebsiteAgentCell.parsePromptFamily(
                promptFamily,
              ),
          }
        : {}),
      ...(report.questionSha256
        ? { questionSha256: report.questionSha256 }
        : {}),
      ...(fixtureBranch ? { fixtureBranch } : {}),
      daemon: report.daemon === true,
      ...(report.runs !== undefined ? { runs: report.runs } : {}),
      ...(report.question !== undefined ? { question: report.question } : {}),
      samples,
    };
  }

  /** Tells whether a value is a published cell, of today's form or an older one. */
  export function isStored(
    cell: unknown,
  ): cell is ITtscBenchmarkGraphWebsiteAgentCell.IStored {
    const { isRecord } = TtscBenchmarkObject;
    const { isHarness, isPromptFamily, isRepo, isTool } =
      ITtscBenchmarkGraphWebsiteAgentCell;
    if (!isRecord(cell)) return false;
    const { samples } = cell;
    const optionalArm = (arm: unknown) =>
      arm === undefined || Array.isArray(arm);
    return (
      typeof cell.harness === "string" &&
      isHarness(cell.harness) &&
      typeof cell.repo === "string" &&
      isRepo(cell.repo) &&
      typeof cell.model === "string" &&
      (cell.tool === undefined ||
        (typeof cell.tool === "string" && isTool(cell.tool))) &&
      (cell.promptId === undefined || typeof cell.promptId === "string") &&
      (cell.promptFamily === undefined ||
        (typeof cell.promptFamily === "string" &&
          isPromptFamily(cell.promptFamily))) &&
      (cell.daemon === undefined || typeof cell.daemon === "boolean") &&
      (samples === undefined ||
        (isRecord(samples) &&
          optionalArm(samples.baseline) &&
          optionalArm(samples.graph)))
    );
  }

  /**
   * Serializes exactly the axes rendered by the graph benchmark website.
   *
   * A prompt identifier narrows the cell within its family, so two prompts of
   * one family are two cells. Fixture branch, reasoning effort, and setup
   * duration are metadata, so they cannot create a second visible copy of a
   * remeasured cell.
   */
  export function key(cell: ITtscBenchmarkGraphWebsiteAgentCell): string {
    return JSON.stringify([
      cell.harness,
      cell.tool ?? "ttsc-graph",
      cell.repo,
      cell.promptId ?? "",
      cell.promptFamily ?? "project-specific",
      cell.model,
      cell.daemon === true ? "daemon" : "single",
    ]);
  }

  /**
   * Puts a new measurement in place of a published cell.
   *
   * Metadata that the new report leaves out stays. The mark of void token
   * counts goes, because the new counts replace the ones it speaks of.
   */
  export function replace<Cell extends ITtscBenchmarkGraphWebsiteAgentCell>(
    published: Cell,
    measured: Cell,
  ): Cell {
    const { recountIssue: _, ...metadata } = published;
    return { ...metadata, ...measured };
  }

  /**
   * Adds a measured cell to the published ones, or puts it in place of its
   * older measurement.
   *
   * A cell stays when either of its arms holds more samples than the new one.
   * That is the rule of publication and no failure, so it warns and returns.
   */
  export function upsert(
    cells: ITtscBenchmarkGraphWebsiteAgentCell.IStored[],
    cell: ITtscBenchmarkGraphWebsiteAgentCell.IStored,
  ): void {
    const at = cells.findIndex((old) => key(old) === key(cell));
    if (at < 0) {
      cells.push(cell);
      return;
    }
    const existing = cells[at]!;
    const existingBaseline = existing.samples?.baseline?.length ?? 0;
    const existingGraph = existing.samples?.graph?.length ?? 0;
    const nextBaseline = cell.samples?.baseline?.length ?? 0;
    const nextGraph = cell.samples?.graph?.length ?? 0;
    if (nextBaseline < existingBaseline || nextGraph < existingGraph) {
      console.warn(
        `skip thinner agent cell: ${cell.tool ?? "ttsc-graph"} / ${
          cell.repo
        } / ${cell.modelVersion ?? cell.model} / ${
          cell.promptFamily ?? "project-specific"
        } (${nextBaseline}/${nextGraph} < ${existingBaseline}/${existingGraph})`,
      );
      return;
    }
    cells[at] = replace(existing, cell);
  }
}
