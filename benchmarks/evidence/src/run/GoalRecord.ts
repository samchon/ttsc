import type { ITtscEvidenceBenchmarkGoalRecord } from "../structures/ITtscEvidenceBenchmarkGoalRecord";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../structures/ITtscEvidenceBenchmarkInstructionPlanEntry";
import type { ITtscEvidenceBenchmarkRunState } from "../structures/ITtscEvidenceBenchmarkRunState";
import type { ITtscEvidenceBenchmarkTokenUsage } from "../structures/ITtscEvidenceBenchmarkTokenUsage";
import { TokenUsage } from "./TokenUsage";

/** Rules of one retained Goal: how it opens, what it is, what it cost. */
export namespace GoalRecord {
  /** A Goal whose last turn ended and whose cost is written down. */
  export type Sealed = ITtscEvidenceBenchmarkGoalRecord & {
    goal: Record<string, unknown>;
    terminalTurnId: string;
    tokenUsageEnd: ITtscEvidenceBenchmarkTokenUsage;
  };

  /**
   * Whether a Goal is complete and its record proves what it cost: the counters
   * were read at its last turn, they rose, and the cost is their rise.
   */
  export function isSealed(
    record: ITtscEvidenceBenchmarkGoalRecord | undefined,
  ): record is Sealed {
    if (
      record?.goal?.status !== "complete" ||
      record.terminalTurnId === null ||
      !record.terminalTurnCompleted ||
      !record.threadIdle ||
      record.tokenUsageTurnId !== record.terminalTurnId ||
      record.tokenUsageEnd === null
    )
      return false;
    const spent: ITtscEvidenceBenchmarkTokenUsage | undefined =
      TokenUsage.subtract(record.tokenUsageEnd, record.tokenUsageStart);
    return (
      spent !== undefined &&
      spent.totalTokens > 0 &&
      TokenUsage.same(record.tokenUsage, spent)
    );
  }

  /**
   * Whether the counters of a Goal go on from where they stood before it.
   *
   * That is the end of the Goal before it. The first Goal of a thread starts at
   * zero, or at the counters of the thread that it was forked from. A Goal that
   * an operator warning replaced had spent tokens already, so the Goal in its
   * place starts at or above that point.
   */
  export function follows(
    state: ITtscEvidenceBenchmarkRunState,
    record: ITtscEvidenceBenchmarkGoalRecord,
  ): boolean {
    const nativeStart: number = state.nativeThreadStartInstructionIndex ?? 0;
    // Another thread measured this one, and its run judged it.
    if (record.index < nativeStart) return true;
    const starts: ITtscEvidenceBenchmarkTokenUsage[] = [];
    if (record.index === nativeStart) starts.push(TokenUsage.zero());
    const previous: ITtscEvidenceBenchmarkTokenUsage | null | undefined =
      state.goals.find(
        (candidate) => candidate.index === record.index - 1,
      )?.tokenUsageEnd;
    if (previous !== null && previous !== undefined) starts.push(previous);
    const warned: boolean =
      state.operatorWarnings?.some(
        (warning) => warning.instructionIndex === record.index,
      ) === true;
    return starts.some((start) =>
      warned
        ? TokenUsage.subtract(record.tokenUsageStart, start) !== undefined
        : TokenUsage.same(record.tokenUsageStart, start),
    );
  }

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
