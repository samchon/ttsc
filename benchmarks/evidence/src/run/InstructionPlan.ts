import { EvidenceBenchmarkInstruction } from "../EvidenceBenchmarkInstruction";
import type { ITtscEvidenceBenchmarkGoalRecord } from "../structures/ITtscEvidenceBenchmarkGoalRecord";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../structures/ITtscEvidenceBenchmarkInstructionPlanEntry";
import type { ITtscEvidenceBenchmarkProcessRecord } from "../structures/ITtscEvidenceBenchmarkProcessRecord";
import type { ITtscEvidenceBenchmarkRunState } from "../structures/ITtscEvidenceBenchmarkRunState";
import type { EvidenceBenchmarkReviewScope } from "../typings/EvidenceBenchmarkReviewScope";
import { GoalRecord } from "./GoalRecord";
import { ReviewTransition } from "./ReviewTransition";
import { TokenUsage } from "./TokenUsage";

/** Judges whether the retained state of a run fits its instruction plan. */
export namespace InstructionPlan {
  /** Proves that a resume can go on from the cursor of the state. */
  export function assertResumable(
    state: ITtscEvidenceBenchmarkRunState,
    entries: readonly ITtscEvidenceBenchmarkInstructionPlanEntry[],
  ): void {
    const legacy: boolean = entries.some(
      (entry) => entry.kind === "legacy-base",
    );
    if (legacy) {
      const expected = EvidenceBenchmarkInstruction.legacyPlan(state.arm);
      if (
        entries.length !== expected.length ||
        entries.some(
          (entry, index) =>
            entry.kind !== "legacy-base" ||
            entry.name !== expected[index]?.name ||
            entry.relativePath !== expected[index]?.relativePath ||
            entry.reviewScope !== undefined ||
            entry.reviewAttempt !== undefined ||
            entry.reviewFeedback !== undefined,
        ) ||
        (state.supervisionPauses?.length ?? 0) !== 0
      )
        throw new Error("Retained legacy instruction plan changed.");
    } else {
      const base: ITtscEvidenceBenchmarkInstructionPlanEntry[] =
        EvidenceBenchmarkInstruction.plan(state.arm);
      const retainedBase = entries.filter((entry) => entry.kind === "base");
      if (
        retainedBase.length !== base.length ||
        retainedBase.some(
          (entry, index) =>
            entry.name !== base[index]?.name ||
            entry.relativePath !== base[index]?.relativePath ||
            entry.reviewScope !== undefined ||
            entry.reviewAttempt !== undefined ||
            entry.reviewFeedback !== undefined,
        )
      )
        throw new Error("Retained benchmark base instruction plan changed.");
      let supplementCount = 0;
      for (const scope of ["backend", "frontend", "overall"] as const) {
        // The arms do not share a scope list. Evidence has two review scopes
        // and no third, so its plan carries `overall-final` with no
        // `overall-review` before it, and demanding one here would refuse the
        // arm's own base plan. The expectation comes from the base plan rather
        // than from the retained entries, so a plan that dropped a review its
        // arm does have is still refused.
        if (!base.some((entry) => entry.name === `${scope}-review`)) {
          if (entries.some((entry) => entry.reviewScope === scope))
            throw new Error("Retained review supplementation plan is invalid.");
          continue;
        }
        const review: number = entries.findIndex(
          (entry) => entry.kind === "base" && entry.name === `${scope}-review`,
        );
        const final: number = entries.findIndex(
          (entry) => entry.kind === "base" && entry.name === `${scope}-final`,
        );
        const supplements = entries.slice(review + 1, final);
        supplementCount += supplements.length;
        if (
          review < 0 ||
          final <= review ||
          supplements.some(
            (entry, index) =>
              state.arm !== "plain" ||
              entry.kind !== "review-supplement" ||
              entry.name !== `${scope}-remind-${index + 1}` ||
              entry.relativePath !== `plain/${scope}/remind.md` ||
              entry.reviewScope !== scope ||
              entry.reviewAttempt !== index + 1 ||
              entry.reviewFeedback?.trim().length === 0,
          ) ||
          supplements.length >
            EvidenceBenchmarkInstruction.REVIEW_SUPPLEMENT_LIMIT
        )
          throw new Error("Retained review supplementation plan is invalid.");
      }
      if (entries.length !== base.length + supplementCount)
        throw new Error("Retained review supplementation plan is invalid.");
    }
    if (
      state.nextInstructionIndex < 0 ||
      state.nextInstructionIndex > entries.length ||
      state.goals.some(
        (goal) =>
          goal.index < 0 ||
          goal.index >= entries.length ||
          goal.name !== entries[goal.index]?.name ||
          goal.relativePath !== entries[goal.index]?.relativePath,
      ) ||
      new Set(state.goals.map((goal) => goal.index)).size !== state.goals.length
    )
      throw new Error("Retained Goals do not match the instruction plan.");
    for (let index = 0; index < state.nextInstructionIndex; ++index) {
      const goal = state.goals.find((candidate) => candidate.index === index);
      if (
        goal?.goal?.status !== "complete" ||
        goal.terminalTurnId === null ||
        !goal.terminalTurnCompleted ||
        !goal.threadIdle ||
        goal.tokenUsageTurnId !== goal.terminalTurnId ||
        goal.tokenUsageEnd === null
      )
        throw new Error("Retained completed Goal prefix is invalid.");
    }
    if (state.goals.some((goal) => goal.index > state.nextInstructionIndex))
      throw new Error("Retained Goals extend beyond the current cursor.");
    assertReviewed(state, entries);
  }

  /** Proves that every objective of the plan has its exact measured Goal. */
  export function assertCompleted(
    state: ITtscEvidenceBenchmarkRunState,
    entries: readonly ITtscEvidenceBenchmarkInstructionPlanEntry[],
  ): void {
    if (
      state.nextInstructionIndex !== entries.length ||
      state.goals.length !== entries.length
    )
      throw new Error("Codex retained an invalid completed cursor.");
    const nativeStart: number = state.nativeThreadStartInstructionIndex ?? 0;
    if (
      !Number.isSafeInteger(nativeStart) ||
      nativeStart < 0 ||
      nativeStart >= entries.length ||
      (nativeStart !== 0 &&
        (nativeStart !== 1 ||
          state.checkpoints?.some(
            (checkpoint) => checkpoint.name === "backend-start",
          ) !== true))
    )
      throw new Error("Codex retained an invalid native thread boundary.");
    entries.forEach((entry, index) => {
      const record: ITtscEvidenceBenchmarkGoalRecord | undefined =
        state.goals.find((candidate) => candidate.index === index);
      const previous: ITtscEvidenceBenchmarkGoalRecord | undefined =
        index === 0
          ? undefined
          : state.goals.find((candidate) => candidate.index === index - 1);
      if (
        record === undefined ||
        record.name !== entry.name ||
        record.relativePath !== entry.relativePath ||
        record.objectiveText !==
          `${record.prescribedText}\n\n${record.continuationText}` ||
        (index >= nativeStart
          ? record.goal?.threadId !== state.sessionId
          : typeof record.goal?.threadId !== "string") ||
        !GoalRecord.sameObjective(
          record.goal?.objective,
          record.objectiveText,
        ) ||
        record.goal?.status !== "complete" ||
        record.terminalTurnId === null ||
        !record.terminalTurnCompleted ||
        !record.threadIdle ||
        record.tokenUsageTurnId !== record.terminalTurnId ||
        record.tokenUsageEnd === null ||
        !TokenUsage.advanced(record.tokenUsageEnd, record.tokenUsageStart) ||
        !TokenUsage.same(
          record.tokenUsage,
          TokenUsage.subtract(record.tokenUsageEnd, record.tokenUsageStart)!,
        ) ||
        (index === 0 || index === nativeStart
          ? !TokenUsage.same(record.tokenUsageStart, TokenUsage.zero())
          : previous?.tokenUsageEnd === null ||
            previous?.tokenUsageEnd === undefined ||
            !TokenUsage.same(record.tokenUsageStart, previous.tokenUsageEnd))
      )
        throw new Error("Codex retained an invalid completed Goal.");
    });
    const last: ITtscEvidenceBenchmarkGoalRecord | undefined = state.goals.find(
      (candidate) => candidate.index === entries.length - 1,
    );
    if (
      last?.tokenUsageEnd === null ||
      last?.tokenUsageEnd === undefined ||
      !TokenUsage.same(state.threadTokenUsage, last.tokenUsageEnd)
    )
      throw new Error("Codex retained invalid total measurements.");
    const terminal: ITtscEvidenceBenchmarkProcessRecord | undefined =
      state.processes.at(-1);
    if (
      terminal === undefined ||
      ((terminal.exitCode !== 0 || terminal.signal !== null) &&
        terminal.shutdownForced !== true)
    )
      throw new Error("Codex retained an invalid terminal process.");
  }

  /** Proves that every completed review went on as its verdict decided. */
  function assertReviewed(
    state: ITtscEvidenceBenchmarkRunState,
    entries: readonly ITtscEvidenceBenchmarkInstructionPlanEntry[],
  ): void {
    const completedBoundaries = entries
      .slice(0, state.nextInstructionIndex)
      .map((entry, goalIndex) => ({
        goalIndex,
        boundary: EvidenceBenchmarkInstruction.reviewBoundary(entry),
      }))
      .filter(
        (
          value,
        ): value is {
          goalIndex: number;
          boundary: { scope: EvidenceBenchmarkReviewScope; attempt: number };
        } => value.boundary !== undefined,
      );
    const pauses = state.supervisionPauses ?? [];
    if (state.arm === "evidence") {
      if (pauses.length !== 0)
        throw new Error("Evidence run retained a Plain review decision.");
      return;
    }
    if (pauses.length !== completedBoundaries.length)
      throw new Error("Plain review boundaries do not match retained pauses.");
    pauses.forEach((pause, index) => {
      const completed = completedBoundaries[index]!;
      const goal = state.goals.find(
        (candidate) => candidate.index === completed.goalIndex,
      );
      const verdict = pause.verdict;
      const latest = index === pauses.length - 1;
      if (
        pause.scope !== completed.boundary.scope ||
        pause.attempt !== completed.boundary.attempt ||
        pause.goalIndex !== completed.goalIndex ||
        pause.afterGoal !== entries[completed.goalIndex]?.name ||
        goal?.name !== pause.afterGoal ||
        goal.terminalTurnId === null ||
        !goal.terminalTurnCompleted ||
        !goal.threadIdle
      )
        throw new Error("Plain review pause does not match its completed Goal.");
      if (verdict === undefined) {
        if (
          !latest ||
          (state.status !== "awaiting-review-verdict" &&
            (state.status !== "running" || state.interruption !== undefined)) ||
          pause.resumedAt !== undefined ||
          state.nextInstructionIndex !== pause.goalIndex + 1
        )
          throw new Error("Plain review pause lacks its required verdict.");
        return;
      }
      const pendingResume =
        latest &&
        state.status === "awaiting-review-verdict" &&
        state.nextInstructionIndex === pause.goalIndex + 1;
      if (
        !ReviewTransition.judges(verdict, pause, goal.terminalTurnId) ||
        !ReviewTransition.leadsTo(
          pause,
          verdict,
          entries[pause.goalIndex + 1],
        ) ||
        (pendingResume
          ? pause.resumedAt !== undefined
          : verdict.action === "quality-failed"
            ? // Retained history once the run continued past it.
              latest &&
              (state.status !== "quality-failed" ||
                pause.resumedAt !== undefined ||
                state.nextInstructionIndex !== pause.goalIndex + 1)
            : pause.resumedAt === undefined)
      )
        throw new Error("Plain review verdict transition is invalid.");
    });
  }
}
