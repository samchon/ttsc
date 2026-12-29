import { copyToClipboard } from "./copyToClipboard";

/**
 * Copy-action outcome published by {@link PlaygroundClipboardFeedback}.
 *
 * @evidence contracts/common.md#principled-implementation Three literal states distinguish idle, confirmed clipboard write and rejected/unavailable clipboard write.
 * @evidence contracts/common.md#clear-and-simple-design Shared state union lets ResultViewer and PlaygroundShareSession map outcomes to their own button copy without duplicating epoch or timer state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every clipboard outcome stays explicit; rejections never masquerade as copied.
 * @evidence contracts/common.md#meaningful-documentation Native prose names all three feedback states under the documentation skill.
 */
export type PlaygroundClipboardStatus = "idle" | "copied" | "failed";

/**
 * Configuration for {@link PlaygroundClipboardFeedback}.
 *
 * @evidence contracts/common.md#principled-implementation Separates status publication and timing policy from clipboard invocation and epoch fencing.
 * @evidence contracts/common.md#clear-and-simple-design One options record configures both ResultViewer and PlaygroundShareSession.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Timing values are explicit caller policy with no hidden browser globals.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains member ownership under the documentation skill.
 */
export interface IPlaygroundClipboardFeedbackOptions {
  /**
   * Publish the latest copy feedback status for the current epoch.
   *
   * @evidence contracts/common.md#principled-implementation Delivers only epoch-fenced idle, copied or failed transitions to the owning UI or session.
   * @evidence contracts/common.md#clear-and-simple-design Keeps React state updates outside the DOM-free feedback controller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only publishes real clipboard outcomes or timed idle resets.
   * @evidence contracts/common.md#meaningful-documentation Native prose states publication role under the documentation skill.
   */
  onStatus: (status: PlaygroundClipboardStatus) => void;

  /** Milliseconds before the status resets back to `"idle"`. */
  resetMs: number;

  /**
   * Whether a `"failed"` outcome also resets to `"idle"` after `resetMs`.
   * Defaults to `false`.
   */
  resetOnFailed?: boolean;

  /**
   * Whether starting a new copy immediately publishes `"idle"` before the
   * clipboard write settles. Defaults to `false`.
   */
  clearOnStart?: boolean;
}

/**
 * Own epoch-fenced clipboard copy requests and timed feedback reset.
 *
 * Shared by `ResultViewer` and `PlaygroundShareSession` so overlapping writes,
 * clipboard rejections and unmount timer disposal follow one owner.
 *
 * @evidence contracts/common.md#principled-implementation Monotonic epochs fence out-of-order clipboard settlements and disposal clears pending reset timers.
 * @evidence contracts/common.md#clear-and-simple-design Unifies the duplicated copy-epoch and timer state machine into one DOM-free class.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Status transitions follow actual copyToClipboard settlement rather than assuming write success.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain shared ownership and epoch fencing under the documentation skill.
 */
export class PlaygroundClipboardFeedback {
  private epoch = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    private readonly options: IPlaygroundClipboardFeedbackOptions,
  ) {}

  /**
   * Copy `text` through `clipboard` and publish epoch-fenced feedback.
   *
   * @evidence contracts/common.md#principled-implementation Captures a monotonic epoch before awaiting clipboard settlement and schedules reset only while that epoch remains current.
   * @evidence contracts/common.md#clear-and-simple-design One method serves both click and keyboard triggers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Clipboard denial or absence publishes `"failed"` instead of `"copied"`.
   * @evidence contracts/common.md#meaningful-documentation Native prose describes async fencing and reset behavior under the documentation skill.
   */
  public copy(
    text: string,
    clipboard: Pick<Clipboard, "writeText"> | undefined,
  ): Promise<boolean> {
    const epoch = ++this.epoch;
    this.clearTimer();
    if (this.options.clearOnStart) this.options.onStatus("idle");
    return copyToClipboard(text, clipboard).then((accepted) => {
      if (this.epoch !== epoch) return accepted;
      this.options.onStatus(accepted ? "copied" : "failed");
      if (accepted || this.options.resetOnFailed) {
        this.clearTimer();
        const timer = setTimeout(() => {
          if (this.timer === timer && this.epoch === epoch) {
            this.timer = null;
            this.options.onStatus("idle");
          }
        }, this.options.resetMs);
        this.timer = timer;
      }
      return accepted;
    });
  }

  /**
   * Cancel pending clipboard feedback and active reset timers on disposal.
   *
   * @evidence contracts/common.md#principled-implementation Advancing the epoch prevents late clipboard promises from publishing after unmount, and clearTimeout releases the timer handle.
   * @evidence contracts/common.md#clear-and-simple-design Single cleanup boundary for unmount effects.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releases timers explicitly rather than relying on garbage collection.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal effect under the documentation skill.
   */
  public dispose(): void {
    ++this.epoch;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
