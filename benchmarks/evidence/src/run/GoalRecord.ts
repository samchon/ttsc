import type { ITtscEvidenceBenchmarkGoalRecord } from "../structures/ITtscEvidenceBenchmarkGoalRecord";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../structures/ITtscEvidenceBenchmarkInstructionPlanEntry";
import type { ITtscEvidenceBenchmarkRunState } from "../structures/ITtscEvidenceBenchmarkRunState";
import type { ITtscEvidenceBenchmarkTokenUsage } from "../structures/ITtscEvidenceBenchmarkTokenUsage";
import { TokenUsage } from "./TokenUsage";

/** Rules of one retained Goal: how it opens, what it is, what it cost. */
export namespace GoalRecord {
  /** Creates the record of an objective that the thread has not received. */
  export function open(props: {
    index: number;
    entry: ITtscEvidenceBenchmarkInstructionPlanEntry;
    objective: Pick<
      ITtscEvidenceBenchmarkGoalRecord,
      "prescribedText" | "continuationText" | "objectiveText"
    >;
    /** Counters of the thread before the objective. */
    usage: ITtscEvidenceBenchmarkTokenUsage;
  }): ITtscEvidenceBenchmarkGoalRecord {
    return {
      index: props.index,
      name: props.entry.name,
      relativePath: props.entry.relativePath,
      prescribedText: props.objective.prescribedText,
      continuationText: props.objective.continuationText,
      objectiveText: props.objective.objectiveText,
      goal: null,
      terminalTurnId: null,
      terminalTurnCompleted: false,
      threadIdle: false,
      tokenUsageTurnId: null,
      tokenUsageStart: structuredClone(props.usage),
      tokenUsageEnd: null,
      tokenUsage: TokenUsage.zero(),
      elapsedMs: 0,
    };
  }

  /** Active time of one Goal, from the cumulative time of its thread. */
  export function elapsedMs(
    state: ITtscEvidenceBenchmarkRunState,
    record: ITtscEvidenceBenchmarkGoalRecord,
  ): number {
    const cumulative: unknown = record.goal?.timeUsedSeconds;
    const previous: ITtscEvidenceBenchmarkGoalRecord | undefined =
      record.index === 0
        ? undefined
        : state.goals.find((candidate) => candidate.index === record.index - 1);
    const baseline: unknown =
      record.index === state.nativeThreadStartInstructionIndex
        ? 0
        : (previous?.goal?.timeUsedSeconds ?? 0);
    if (
      typeof cumulative !== "number" ||
      !Number.isFinite(cumulative) ||
      cumulative < 0 ||
      typeof baseline !== "number" ||
      !Number.isFinite(baseline) ||
      baseline < 0 ||
      cumulative < baseline
    )
      throw new Error("Codex retained an invalid native Goal time boundary.");
    return (cumulative - baseline) * 1_000;
  }

  /** Proves that a native Goal is the one the record describes. */
  export function assertNative(
    record: ITtscEvidenceBenchmarkGoalRecord,
    goal: Record<string, unknown>,
    threadId: string,
  ): void {
    if (
      goal.threadId !== threadId ||
      !sameObjective(goal.objective, record.objectiveText)
    )
      throw new Error(
        "Native Goal does not match the retained thread and objective.",
      );
  }

  /** Compares objectives apart from what Codex changes: the ends of lines. */
  export function sameObjective(actual: unknown, expected: string): boolean {
    if (typeof actual !== "string") return false;
    const canonicalize = (value: string): string =>
      value.replace(/\r\n/gu, "\n").replace(/[\r\n]+$/u, "");
    return canonicalize(actual) === canonicalize(expected);
  }

  /** Whether a native status leaves a Goal that a resume can go on with. */
  export function isRetainedStatus(value: unknown): boolean {
    return (
      value === "active" || value === "complete" || isInterruptedStatus(value)
    );
  }

  /** Whether a native status says that the Goal stopped before its end. */
  export function isInterruptedStatus(value: unknown): boolean {
    return (
      value === "paused" ||
      value === "blocked" ||
      value === "usageLimited" ||
      value === "budgetLimited"
    );
  }
}
