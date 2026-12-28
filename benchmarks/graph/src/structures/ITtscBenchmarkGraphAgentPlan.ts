import type { TtscBenchmarkGraph } from "../TtscBenchmarkGraph.ts";
import type { ITtscBenchmarkAgentSample } from "./ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** What one run of an agent harness measures, whichever agent answers. */
export interface ITtscBenchmarkGraphAgentPlan {
  /** Project that the agent explores. */
  repo: TtscBenchmarkGraph.ProjectName;

  /** Branch of its fixture repository. */
  branch: string;

  /** Absolute path of the checkout. */
  directory: string;

  /** Tsconfig of the measured program, relative to the checkout. */
  tsconfig: string;

  /** Whether the graph arm installs the dependencies first. */
  install: boolean;

  /** Question without the line of an arm. */
  question: string;

  /** Origin of the question, which every sample carries. */
  provenance: Pick<ITtscBenchmarkAgentSample, "promptId" | "questionSha256">;

  /** Family of the question, or `custom` for a question of the operator. */
  promptFamily: string;

  /** Model that the agent is asked for. */
  model: string;

  /** Arms to measure. */
  arms: readonly ITtscBenchmarkAgentSample.Arm[];

  /** Tool of the graph arm. */
  tool: ITtscBenchmarkGraphAgentPlan.Tool;

  /** Milliseconds that the tool took to build its index. */
  toolSetupMs?: number;

  /** Samples of each arm. */
  runs: number;

  /** Attempts that follow a failed one. */
  retries: number;

  /** Attempts that may run at once. */
  concurrency: number;

  /** Absolute path of the report. */
  reportFile: string;

  /** Directory of the traces and the logs, which stays after the run. */
  traceDirectory: string;
}

export namespace ITtscBenchmarkGraphAgentPlan {
  /** Tool that a graph arm can hold. */
  export type Tool = Exclude<
    ITtscBenchmarkGraphWebsiteAgentCell.Tool,
    "baseline"
  >;
}
