import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";

/** Rules that decide what one agent sample counts for. */
export namespace TtscBenchmarkGraphAgentSample {
  /**
   * Tells whether a sample is a measurement.
   *
   * An overloaded provider answers without tokens. An agent that ended early or
   * never called its tool spent tokens, but it measured something else.
   */
  export function isMeasured(
    sample: Pick<ITtscBenchmarkAgentSample, "ok" | "tokens">,
  ): boolean {
    return sample.tokens > 0 && sample.ok !== false;
  }

  /** Returns the median of one metric over the measured samples (#3668). */
  export function median(
    samples: readonly ITtscBenchmarkAgentSample[],
    metric: ITtscBenchmarkAgentSample.Metric,
  ): number {
    return TtscBenchmarkNumber.median(
      samples.filter(isMeasured).map((sample) => sample[metric] ?? 0),
    );
  }

  /** Tells whether a Claude Code tool belongs to a graph tool or comparator. */
  export function isGraphTool(name: string): boolean {
    return /graph|ttsc|codebase|memory|serena|architecture|trace_path|search_code|semantic_query|index_status|list_projects|find_symbol|references|symbols_overview/i.test(
      name,
    );
  }
}
