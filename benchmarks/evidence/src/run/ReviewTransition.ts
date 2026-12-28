import { EvidenceBenchmarkInstruction } from "../EvidenceBenchmarkInstruction";
import type { ITtscEvidenceBenchmarkInstructionPlanEntry } from "../structures/ITtscEvidenceBenchmarkInstructionPlanEntry";
import type { ITtscEvidenceBenchmarkRunState } from "../structures/ITtscEvidenceBenchmarkRunState";
import type { ITtscEvidenceBenchmarkSupervisionVerdict } from "../structures/ITtscEvidenceBenchmarkSupervisionVerdict";

/** What a verdict on a Plain review leads to, in a run and in its record. */
export namespace ReviewTransition {
  /** A review that waits for its verdict, or received it. */
  export type Pause = NonNullable<
    ITtscEvidenceBenchmarkRunState["supervisionPauses"]
  >[number];

  /**
   * The step that a decision allows: the Final of the scope, or the next
   * supplement.
   *
   * A scope that exhausts its supplementations proceeds to its Final rather
   * than ending the cell. Which attempt a scope stopped converging on is still
   * the measurement, and the retained `decision` keeps it: a verdict reaching
   * Final with `fail` says the review was never proven. What the cell then
   * builds downstream stays measurable, and a campaign comparing two arms keeps
   * both of them building the same application.
   */
  export function next(
    pause: Pick<Pause, "scope" | "attempt">,
    decision: ITtscEvidenceBenchmarkSupervisionVerdict["decision"],
  ):
    | { action: "final" }
    | {
        action: "retry";
        entry: ITtscEvidenceBenchmarkInstructionPlanEntry;
      } {
    if (decision === "pass" || isExhausted(pause)) return { action: "final" };
    const attempt: number = pause.attempt + 1;
    return {
      action: "retry",
      entry: {
        name: `${pause.scope}-remind-${attempt}`,
        relativePath: `plain/${pause.scope}/remind.md`,
        kind: "review-supplement",
        reviewScope: pause.scope,
        reviewAttempt: attempt,
      },
    };
  }

  /**
   * Whether the plan goes on after a pause as its verdict decided.
   *
   * `quality-failed` is the Final under the earlier behaviour, where the last
   * failure ended the cell.
   */
  export function leadsTo(
    pause: Pick<Pause, "scope" | "attempt">,
    verdict: ITtscEvidenceBenchmarkSupervisionVerdict,
    entry: ITtscEvidenceBenchmarkInstructionPlanEntry | undefined,
  ): boolean {
    if (verdict.action === "retry")
      return (
        verdict.decision === "fail" &&
        entry?.kind === "review-supplement" &&
        entry.reviewScope === pause.scope &&
        entry.reviewAttempt === pause.attempt + 1 &&
        entry.reviewFeedback === verdict.feedback
      );
    return (
      (verdict.decision === "pass"
        ? verdict.action === "final"
        : isExhausted(pause)) &&
      entry?.kind === "base" &&
      entry.name === `${pause.scope}-final`
    );
  }

  /** Whether a verdict judged the Goal of the pause that holds it. */
  export function judges(
    verdict: ITtscEvidenceBenchmarkSupervisionVerdict,
    pause: Pause,
    terminalTurnId: string,
  ): boolean {
    return (
      verdict.scope === pause.scope &&
      verdict.attempt === pause.attempt &&
      verdict.goalIndex === pause.goalIndex &&
      verdict.terminalTurnId === terminalTurnId
    );
  }

  function isExhausted(pause: Pick<Pause, "attempt">): boolean {
    return (
      pause.attempt >= EvidenceBenchmarkInstruction.REVIEW_SUPPLEMENT_LIMIT
    );
  }
}
