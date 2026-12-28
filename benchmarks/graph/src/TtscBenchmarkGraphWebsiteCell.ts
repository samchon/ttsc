import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Identity serializer for published graph-agent benchmark cells. */
export namespace TtscBenchmarkGraphWebsiteCell {
  /**
   * Serializes exactly the axes rendered by the graph benchmark website.
   *
   * Fixture branch, reasoning effort, and setup duration are metadata, so they
   * cannot create a second visible copy of a remeasured cell.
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
}
