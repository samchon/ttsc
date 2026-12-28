import type { ITtscBenchmarkAgentSample } from "./ITtscBenchmarkAgentSample.ts";

/** Counters of one measured sample that the website publishes. */
export interface ITtscBenchmarkPublishedSample
  extends
    Pick<ITtscBenchmarkAgentSample, "tokens">,
    Partial<
      Pick<
        ITtscBenchmarkAgentSample,
        | "attempts"
        | "cached"
        | "cost"
        | "durMs"
        | "graph"
        | "grep"
        | "other"
        | "reads"
        | "reasoning"
        | "run"
        | "shell"
        | "shellSource"
        | "sourceTouches"
        | "tools"
        | "turns"
        | "web"
      >
    > {}

/** Companion contract for the samples of one published cell. */
export namespace ITtscBenchmarkPublishedSample {
  /** Published samples of both comparison arms. */
  export type Arms = Record<
    ITtscBenchmarkAgentSample.Arm,
    ITtscBenchmarkPublishedSample[]
  >;
}
