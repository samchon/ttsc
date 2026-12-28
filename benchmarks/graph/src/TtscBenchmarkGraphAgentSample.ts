import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkPublishedSample } from "./structures/ITtscBenchmarkPublishedSample.ts";

/** Rules that decide what one agent sample counts for. */
export namespace TtscBenchmarkGraphAgentSample {
  const PUBLISHED_KEYS = [
    "tokens",
    "cached",
    "reasoning",
    "turns",
    "tools",
    "reads",
    "grep",
    "shell",
    "web",
    "graph",
    "other",
    "sourceTouches",
    "shellSource",
    "cost",
    "durMs",
    "run",
    "attempts",
  ] as const satisfies readonly (keyof ITtscBenchmarkPublishedSample)[];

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

  /** Tells whether a stored value is a measurement with readable counters. */
  export function isPublishable(
    sample: unknown,
  ): sample is ITtscBenchmarkPublishedSample {
    return (
      TtscBenchmarkObject.isRecord(sample) &&
      Number(sample.tokens ?? 0) > 0 &&
      sample.ok !== false &&
      PUBLISHED_KEYS.every(
        (key) => sample[key] === undefined || typeof sample[key] === "number",
      )
    );
  }

  /** Keeps the published counters of the publishable samples of both arms. */
  export function publish(samples: unknown): ITtscBenchmarkPublishedSample.Arms {
    const arms = TtscBenchmarkObject.isRecord(samples) ? samples : {};
    const counters = (arm: unknown): ITtscBenchmarkPublishedSample[] =>
      (Array.isArray(arm) ? arm : []).filter(isPublishable).map((sample) => {
        const published: ITtscBenchmarkPublishedSample = {
          tokens: sample.tokens,
        };
        for (const key of PUBLISHED_KEYS)
          if (sample[key] !== undefined) published[key] = sample[key];
        return published;
      });
    return { baseline: counters(arms.baseline), graph: counters(arms.graph) };
  }

  /** Tells whether a Claude Code tool belongs to a graph tool or comparator. */
  export function isGraphTool(name: string): boolean {
    return /graph|ttsc|codebase|memory|serena|architecture|trace_path|search_code|semantic_query|index_status|list_projects|find_symbol|references|symbols_overview/i.test(
      name,
    );
  }
}
