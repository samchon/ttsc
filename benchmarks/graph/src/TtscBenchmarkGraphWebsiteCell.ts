import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Identity and replacement of published graph-agent benchmark cells. */
export namespace TtscBenchmarkGraphWebsiteCell {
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
