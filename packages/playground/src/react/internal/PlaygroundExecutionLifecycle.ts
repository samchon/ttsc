/**
 * Attempt token whose signal and publication rights end on supersession.
 *
 * An attempt has no end of its own: a program's timers and promises still print
 * after its body returned (samchon/ttsc#2825).
 *
 * @evidence contracts/common.md#principled-implementation Signal propagates cancellation while isCurrent conditions state publication on the same captured owner.
 * @evidence contracts/common.md#clear-and-simple-design One token bundles the attempt capabilities without exposing the controller or lifecycle state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Attempt rights are explicit rather than guessed from elapsed time or the last completed bundle.
 * @evidence contracts/common.md#meaningful-documentation Native prose and member comments explain cancellation and ownership with documentation-skill member spacing.
 */
export interface IPlaygroundExecutionAttempt {
  /** Signal passed through every cancellable step owned by this attempt. */
  readonly signal: AbortSignal;

  /**
   * Whether this attempt may still commit messages or state.
   *
   * @evidence contracts/common.md#principled-implementation Active controller identity decides publication rights.
   * @evidence contracts/common.md#clear-and-simple-design The predicate keeps lifecycle storage private while exposing one decision.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Superseded work cannot regain rights through a successful late result.
   * @evidence contracts/common.md#meaningful-documentation Native prose states publication meaning with tag separation under the documentation skill.
   */
  isCurrent(): boolean;
}

/**
 * Owns the cancellation and stale-write boundary for Execute attempts.
 *
 * React state stays in `PlaygroundShell`; this small state machine keeps the
 * supersession rules independently testable and makes every invalidation path
 * use the same abort behavior.
 *
 * @evidence contracts/common.md#principled-implementation Controller identity fences stale messages; invalidation clears ownership before dispatching synchronous abort listeners.
 * @evidence contracts/common.md#clear-and-simple-design This state machine owns attempts only while React owns rendering and the site owns execution isolation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Shared invalidation corrects ownership directly rather than using separate timing-based cancellation wrappers.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state cancellation ownership and shared invalidation purpose under the documentation skill.
 */
export class PlaygroundExecutionLifecycle {
  private active: AbortController | null = null;

  /**
   * Supersede the active attempt and capture a fresh controller.
   *
   * @evidence contracts/common.md#principled-implementation Invalidation aborts the prior owner before the new controller is installed; the returned closure compares the controller, which no other attempt has.
   * @evidence contracts/common.md#clear-and-simple-design One constructor supplies cancellation and validity for an attempt.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supersession uses the common owning transition instead of stacking compensating callbacks.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines fresh ownership and prior-attempt behavior with tag separation under the documentation skill.
   */
  public begin(): IPlaygroundExecutionAttempt {
    this.invalidate("a newer Execute started");
    const controller = new AbortController();
    this.active = controller;
    return {
      signal: controller.signal,
      isCurrent: () => this.active === controller,
    };
  }

  /**
   * Abort the active attempt and make its callbacks stale.
   *
   * Returns whether an active attempt was canceled.
   *
   * @evidence contracts/common.md#principled-implementation Clearing active identity precedes abort notification, preventing reentrant old callbacks from publishing.
   * @evidence contracts/common.md#clear-and-simple-design One transition handles every invalidation reason and delegates error construction locally.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The actual owner receives cancellation; an absent owner is reported without inventing a task to cancel.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state abort effect and return meaning under the documentation skill.
   */
  public invalidate(reason: string): boolean {
    const active = this.active;
    this.active = null;
    active?.abort(createExecutionAbortError(reason));
    return active !== null;
  }
}

function createExecutionAbortError(reason: string): Error {
  const error = new Error(`Playground execution aborted: ${reason}.`);
  error.name = "AbortError";
  return error;
}
