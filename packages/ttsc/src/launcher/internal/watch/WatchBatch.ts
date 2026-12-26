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
 * It takes at most `LONGEST_STEPS` steps, so a tool that never pauses cannot
 * hold the build back (samchon/ttsc#2117). What it writes later joins the next
 * batch. Even an overdue batch yields to the event loop, which may run the
 * timer late.
 *
 * The owner announces every change with `hear`, opens the batch, asks
 * `complete` after each delivery and closes the batch on shutdown.
 *
 * @evidence contracts/common.md#principled-implementation Counted arrivals tell whether files are still being written. The deadline comes from the first change, and later ones never restart it.
 * @evidence contracts/common.md#clear-and-simple-design This class owns the timer and the count. The launcher owns delivery, the changes and the build.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts All root and delegated changes use the same intervals. No file count or path decides what a burst is.
 * @evidence contracts/common.md#meaningful-documentation The prose gives both intervals, their origin, the limit and the owner's duties.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Node timers require no filesystem, path or process operations.
 * @evidence contracts/performance.md#efficient-algorithms A change costs one addition. A batch starts two timers and one more per step.
 * @evidence contracts/performance.md#reuse-equivalent-work A burst shares one build instead of paying for one that reads half of it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most one timer is pending. Completion and shutdown release it.
 */
export class WatchBatch {
  private timer: NodeJS.Timeout | null = null;
  private heard = 0;
  /** What was heard when the last step began. */
  private before = 0;
  private steps = 0;

  /**
   * @param deliver What asks the watchers for the changes still on their way.
   *   Its owner calls `complete` once they arrived.
   * @param delay The timer to start, `setTimeout` of Node by default.
   */
  public constructor(
    private readonly deliver: () => void,
    private readonly delay: (
      start: () => void,
      milliseconds: number,
    ) => NodeJS.Timeout = setTimeout,
  ) {}

  /**
   * Whether a batch waits or is being delivered, so a change joins it.
   *
   * @evidence contracts/common.md#principled-implementation The timer's handle stays until completion, so delivery belongs to the batch.
   * @evidence contracts/common.md#clear-and-simple-design One handle stands for the whole life of a batch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The state is read, not guessed from elapsed time.
   * @evidence contracts/common.md#meaningful-documentation The prose includes delivery in the answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The answer is held in memory.
   * @evidence contracts/performance.md#efficient-algorithms One comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  public get open(): boolean {
    return this.timer !== null;
  }

  /**
   * Counts a change, whether it opens a batch, joins one or waits for a build.
   *
   * @evidence contracts/common.md#principled-implementation Every change counts once, before the batch it may open.
   * @evidence contracts/common.md#clear-and-simple-design The count says nothing about what changed.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No change is filtered or estimated.
   * @evidence contracts/common.md#meaningful-documentation The prose names the three situations of a change.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation One number changes.
   * @evidence contracts/performance.md#efficient-algorithms One addition per change.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each change is new.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the count is kept.
   */
  public hear(): void {
    ++this.heard;
  }

  /**
   * Opens a batch. The caller has made sure that none is open.
   *
   * @param elapsed Milliseconds the first change already waited, never
   *   negative.
   * @evidence contracts/common.md#principled-implementation The last 20 ms of the wait are a step of their own, so their changes are told from earlier ones.
   * @evidence contracts/common.md#clear-and-simple-design A wait no longer than a step is one step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An overdue batch still starts a timer and delivers.
   * @evidence contracts/common.md#meaningful-documentation The prose states the precondition and the unit of the argument.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node timers have no native boundary here.
   * @evidence contracts/performance.md#efficient-algorithms Constant work and at most two timers.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each batch waits for itself.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The second timer replaces the first, which has run.
   */
  public start(elapsed: number): void {
    this.steps = 0;
    const wait = Math.max(0, BATCH_MS - elapsed);
    if (wait <= STEP_MS) this.step(wait);
    else this.timer = this.delay(() => this.step(STEP_MS), wait - STEP_MS);
  }

  /**
   * Ends the batch once a delivery is over, or waits another step.
   *
   * @returns Whether the build can start.
   * @evidence contracts/common.md#principled-implementation A change since the step began means files are still being written, wherever it was reported.
   * @evidence contracts/common.md#clear-and-simple-design The caller starts the build or does nothing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The limit counts steps. It bounds the wait of a tool that never pauses and changes nothing for others.
   * @evidence contracts/common.md#meaningful-documentation The prose names both outcomes and the result.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The decision reads two counts.
   * @evidence contracts/performance.md#efficient-algorithms Constant work per delivery.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each step asks about its own interval.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A finished batch releases its timer.
   */
  public complete(): boolean {
    if (this.heard !== this.before && this.steps < LONGEST_STEPS) {
      ++this.steps;
      this.step(STEP_MS);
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

  /** Wait once more, and tell what is heard from now on. */
  private step(milliseconds: number): void {
    this.before = this.heard;
    this.timer = this.delay(this.deliver, milliseconds);
  }
}

/** How long a batch waits from its first change. */
const BATCH_MS = 60;

/** How long nothing may be heard before a build. */
const STEP_MS = 20;

/** How often a batch waits again, which ends it about 500 ms after it began. */
const LONGEST_STEPS = 22;
