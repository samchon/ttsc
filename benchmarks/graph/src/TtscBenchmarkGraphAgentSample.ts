import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./structures/ITtscBenchmarkGraphAgentReport.ts";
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

  /**
   * Tells whether the trace of one run is a measurement.
   *
   * A trace holds no verdict, so the sample of the run in its report decides.
   * Without that sample the trace counts.
   */
  export function isMeasuredTrace(
    report: unknown,
    arm: string,
    run: number,
  ): boolean {
    const { isRecord } = TtscBenchmarkObject;
    const samples =
      isRecord(report) && isRecord(report.samples)
        ? report.samples[arm]
        : undefined;
    const sample: unknown = Array.isArray(samples)
      ? samples.find(
          (candidate) => isRecord(candidate) && candidate.run === run,
        )
      : undefined;
    return (
      !isRecord(sample) ||
      isMeasured({
        ok: sample.ok !== false,
        tokens: typeof sample.tokens === "number" ? sample.tokens : 0,
      })
    );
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

  /** Tells whether a value is a complete sample, measured or failed. */
  export function is(value: unknown): value is ITtscBenchmarkAgentSample {
    const { isRecord } = TtscBenchmarkObject;
    if (!isRecord(value)) return false;
    const optional = (key: string, type: "number" | "string") =>
      value[key] === undefined || typeof value[key] === type;
    return (
      ["durMs", "graph", "shell", "tokens", "tools", "web"].every(
        (key) => typeof value[key] === "number",
      ) &&
      PUBLISHED_KEYS.every((key) => optional(key, "number")) &&
      ["modelVersion", "promptId", "questionSha256"].every((key) =>
        optional(key, "string"),
      ) &&
      typeof value.ok === "boolean" &&
      typeof value.answer === "string" &&
      typeof value.error === "string" &&
      Array.isArray(value.shellCommands) &&
      value.shellCommands.every((command) => typeof command === "string") &&
      (value.types === undefined ||
        (isRecord(value.types) &&
          Object.values(value.types).every(
            (count) => typeof count === "number",
          ))) &&
      (value.usage === undefined ||
        (Array.isArray(value.usage) &&
          value.usage.every(
            (turn) =>
              isRecord(turn) &&
              ["input", "cachedInput", "output", "reasoning"].every(
                (key) => typeof turn[key] === "number",
              ),
          )))
    );
  }

  /** Keeps the published counters of the measured samples of both arms. */
  export function publish(
    samples: ITtscBenchmarkGraphAgentReport["samples"],
  ): ITtscBenchmarkPublishedSample.Arms {
    const counters = (
      arm: readonly ITtscBenchmarkAgentSample[],
    ): ITtscBenchmarkPublishedSample[] =>
      arm.filter(isMeasured).map((sample) => {
        const published: ITtscBenchmarkPublishedSample = {
          tokens: sample.tokens,
        };
        for (const key of PUBLISHED_KEYS)
          if (sample[key] !== undefined) published[key] = sample[key];
        return published;
      });
    return {
      baseline: counters(samples.baseline),
      graph: counters(samples.graph),
    };
  }

  /** Tells whether a Claude Code tool belongs to a graph tool or comparator. */
  export function isGraphTool(name: string): boolean {
    return /graph|ttsc|codebase|memory|serena|architecture|trace_path|search_code|semantic_query|index_status|list_projects|find_symbol|references|symbols_overview/i.test(
      name,
    );
  }
}
