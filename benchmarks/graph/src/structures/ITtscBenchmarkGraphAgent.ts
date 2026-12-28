import type { TtscBenchmarkGraphAgentRoot } from "../TtscBenchmarkGraphAgentRoot.ts";
import type { ITtscBenchmarkAgentSample } from "./ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./ITtscBenchmarkGraphAgentPlan.ts";
import type { ITtscBenchmarkGraphAgentReport } from "./ITtscBenchmarkGraphAgentReport.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./ITtscBenchmarkGraphWebsiteAgentCell.ts";
import type { TtscBenchmarkProcess } from "./TtscBenchmarkProcess.ts";

/** What one agent adds to the harness that every agent shares. */
export interface ITtscBenchmarkGraphAgent {
  /** Program of the agent, which also names its directory and its limit. */
  program: "claude" | "codex";

  /** Name of the agent in a report, and for a tool that fits itself to it. */
  harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness;

  /** Model without `--model`. */
  model: string;

  /** File name of the report without `--report`. */
  report: string;

  /** Options that this agent alone has. Each takes a value. */
  options: readonly string[];

  /**
   * Reads the options of the agent, before anything is prepared.
   *
   * @param options Parsed options of the harness by their names.
   * @param environment Variables of the harness.
   */
  configure(
    options: Readonly<Record<string, string | undefined>>,
    environment: NodeJS.ProcessEnv,
  ): ITtscBenchmarkGraphAgent.IConfiguration;

  /**
   * Counts what one run did.
   *
   * @param result Output and exit of the agent.
   * @param elapsedMs Wall time of the run.
   */
  parse(
    result: TtscBenchmarkProcess.ISpawnResult,
    elapsedMs: number,
  ): ITtscBenchmarkAgentSample;
}

export namespace ITtscBenchmarkGraphAgent {
  /** An agent whose options were read. */
  export interface IConfiguration {
    /** Settings of the agent that its report names. */
    report: Pick<ITtscBenchmarkGraphAgentReport, "claudeStartupGraceMs">;

    /** Prepares one arm, and returns what asks the agent once. */
    open(
      session: ISession,
    ): (question: IQuestion) => Promise<TtscBenchmarkProcess.ISpawnResult>;
  }

  /** Surroundings of every run of one arm. */
  export interface ISession {
    /** Arm that the runs belong to. */
    arm: ITtscBenchmarkAgentSample.Arm;

    /** Owner of the homes and of the started agents. */
    root: TtscBenchmarkGraphAgentRoot;

    /** Checkout and model of the runs. */
    plan: Pick<ITtscBenchmarkGraphAgentPlan, "directory" | "model">;

    /** Reasoning effort of the runs. */
    effort: string;

    /** Server that the arm mounts; the baseline arm has none. */
    server?: ITtscBenchmarkGraphAgent.IServer;

    /** Home of the operator, which holds the logins. */
    home: string;

    /** Variables of the harness, which the agent inherits. */
    environment: NodeJS.ProcessEnv;
  }

  /** One graph tool and the way to start its server. */
  export interface IServer {
    /** Tool that the server belongs to. */
    tool: ITtscBenchmarkGraphAgentPlan.Tool;

    /** Command, arguments and variables of the server. */
    command: TtscBenchmarkProcess.IMcpServer;
  }

  /** One attempt to get an answer. */
  export interface IQuestion {
    /** Name of the run, which its files share. */
    name: string;

    /** Complete prompt. */
    prompt: string;
  }
}
