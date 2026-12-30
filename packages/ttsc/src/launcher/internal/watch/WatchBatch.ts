/**
 * Decides when the changes of a watch become one build.
 *
 * A batch opens with its first change and waits 60 ms, counting the time that
 * change spent waiting for an active build and in the system
 * (`watchChangeWaited`). A single edit waits no longer. If a change was heard
 * in the last 20 ms, or by the delivery that follows them, more files are
 * probably being written, and a build would read a tree nobody saved. The batch
 * then waits in steps of 20 ms until one brings nothing (samchon/ttsc#3443).
 *
 * The first change starts a 1000 ms limit, so a tool that never pauses gets its
 * build (samchon/ttsc#2117). A shorter limit cut long bursts in two
 * (samchon/ttsc#4054). Time spent in the running build counts toward it. Timer
 * and worker delivery can run late.
 *
 * The owner calls `hear` for changes while the timer or delivery is pending. It
 * calls `complete` after delivery and `close` on shutdown.
 *
 * @evidence contracts/common.md#principled-implementation The first change sets the deadline. The latest arrival determines whether the last interval was quiet.
 * @evidence contracts/common.md#clear-and-simple-design The batch owns timing and the quiet interval. The launcher owns delivery and the build.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts All root and delegated changes use the same intervals. No file count or path decides what a burst is.
 * @evidence contracts/common.md#meaningful-documentation The prose gives both intervals, their origin, the limit and the owner's duties.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Node timers require no filesystem, path or process operations.
 * @evidence contracts/performance.md#efficient-algorithms One flag records arrivals. The deadline limits further waits even after a late timer or delivery.
 * @evidence contracts/performance.md#reuse-equivalent-work A burst shares one build instead of paying for one that reads half of it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most one timer is pending. Completion and shutdown release it.
 */
export class WatchBatch {
  private timer: NodeJS.Timeout | null = null;
  private changed = false;
  private deadline = 0;

  /**
   * @param deliver What asks the watchers for the changes still on their way.
   *   Its owner calls `complete` once they arrived.
   * @param delay Start a timer on the same clock as `now`.
   * @param now Monotonic milliseconds, including time spent in delivery.
   */
  public constructor(
    private readonly deliver: () => void,
    private readonly delay: (
      start: () => void,
      milliseconds: number,
    ) => NodeJS.Timeout,
    private readonly now: () => number,
  ) {}

  /** Whether a batch waits or is being delivered, so a change joins it. */
  public get open(): boolean {
    return this.timer !== null;
  }

  /**
   * Record a change during the current step or its delivery.
   *
   * @evidence contracts/common.md#principled-implementation Any number of arrivals in one interval has the same effect on the next step.
   * @evidence contracts/common.md#clear-and-simple-design One flag records whether an edit arrived.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No change is filtered or estimated.
   * @evidence contracts/common.md#meaningful-documentation The comment names the timer and delivery interval.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation One boolean changes.
   * @evidence contracts/performance.md#efficient-algorithms One assignment per change.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each change is new.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only a flag is kept.
   */
  public hear(): void {
    this.changed = true;
  }

  /**
   * Opens a batch. The caller has made sure that none is open.
   *
   * @param elapsed Milliseconds the first change already waited, never
   *   negative.
   * @param quiet Milliseconds since the most recent follow-up edit, if any.
   * @param at Clock reading shared by both durations.
   * @evidence contracts/common.md#principled-implementation The first change has already spent part of the delay. A later change during a build counts if it falls within the last step before the scheduled delivery.
   * @evidence contracts/common.md#clear-and-simple-design A wait no longer than a step is one step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An overdue batch still starts a timer and delivers.
   * @evidence contracts/common.md#meaningful-documentation The prose states the precondition and the unit of the argument.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node timers have no native boundary here.
   * @evidence contracts/performance.md#efficient-algorithms Constant work and at most two timers.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each batch waits for itself.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The second timer replaces the first, which has run.
   */
  public start(elapsed: number, quiet = Infinity, at = this.now()): void {
    const wait = Math.max(0, BATCH_MS - elapsed);
    this.deadline = at + LIMIT_MS - elapsed;
    if (wait <= STEP_MS) this.step(wait, quiet + wait < STEP_MS);
    else {
      this.timer = this.delay(() => {
        const remaining = this.nextWait();
        if (remaining > 0) this.step(remaining);
        else this.deliver();
      }, wait - STEP_MS);
    }
  }

  /**
   * Ends the batch once a delivery is over, or waits another step.
   *
   * @returns Whether the build can start.
   * @evidence contracts/common.md#principled-implementation A change since the step began means files are still being written, wherever it was reported.
   * @evidence contracts/common.md#clear-and-simple-design The caller starts the build or does nothing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every extra step consumes the remaining time. The last one can be shorter to respect the limit.
   * @evidence contracts/common.md#meaningful-documentation The prose names both outcomes and the result.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The decision compares monotonic timestamps.
   * @evidence contracts/performance.md#efficient-algorithms Constant work per delivery.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each step asks about its own interval.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A finished batch releases its timer.
   */
  public complete(): boolean {
    const wait = this.changed ? this.nextWait() : 0;
    if (wait > 0) {
      this.step(wait);
      return false;
    }
    this.timer = null;
    return true;
  }

  /**
   * Gives the batch up on shutdown.
   *
   * @evidence contracts/common.md#principled-implementation A cancelled timer delivers nothing.
   * @evidence contracts/common.md#clear-and-simple-design The owner closes once and completes no delivery after it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The timer is cancelled, not ignored.
   * @evidence contracts/common.md#meaningful-documentation The prose states when it is called.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node cancels its own timer.
   * @evidence contracts/performance.md#efficient-algorithms One cancellation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The timer and its callback are released.
   */
  public close(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A late timer or worker reply can use up the rest of the wait. */
  private nextWait(): number {
    return Math.min(STEP_MS, this.deadline - this.now());
  }

  /** Remember edits in the part of the step already spent in a build. */
  private step(milliseconds: number, changed = false): void {
    this.changed = changed;
    this.timer = this.delay(this.deliver, milliseconds);
  }
}

/** How long a batch waits from its first change. */
const BATCH_MS = 60;

/** How long nothing may be heard before a build. */
const STEP_MS = 20;

/** Total wait allowed from the first change, including the initial delay. */
const LIMIT_MS = 1000;
