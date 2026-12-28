import type { ITtscBenchmarkAgentSample } from "./ITtscBenchmarkAgentSample.ts";

/** Report that the harness of one agent writes about the arms it ran. */
export interface ITtscBenchmarkGraphAgentReport {
  /** Agent that answered; older reports do not say it. */
  harness?: string;

  /** Graph comparator that the graph arm held. */
  tool?: string;

  /** Milliseconds that the comparator took to build its index. */
  toolSetupMs?: number;

  /** Milliseconds that a question of Claude Code waited for its server. */
  claudeStartupGraceMs?: number;

  /** Fixture repository that the agent explored. */
  repo?: string;

  /** Branch of the fixture repository. */
  fixtureBranch?: string;

  /** Absolute path of the checkout. */
  repoDir?: string;

  /** Model that the harness asked for, which may be an alias. */
  model?: string;

  /** Exact model that answered, when the agent names it. */
  modelVersion?: string;

  /** Reasoning effort that the harness asked for. */
  effort?: string;

  /** Stable prompt manifest identifier. */
  promptId?: string;

  /** Prompt family of the question. */
  promptFamily?: string;

  /** Exact question text. */
  question?: string;

  /** Verified SHA-256 digest of the question text. */
  questionSha256?: string;

  /** Whether the graph arm reused a resident daemon. */
  daemon?: boolean;

  /** Number of samples that each requested arm should hold. */
  runs?: number;

  /** Absolute path of the directory that holds the traces. */
  traceDir?: string;

  /** Samples by arm. An arm that was not requested is empty. */
  samples: Record<ITtscBenchmarkAgentSample.Arm, ITtscBenchmarkAgentSample[]>;
}
