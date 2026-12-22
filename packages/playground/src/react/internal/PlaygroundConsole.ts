import type { IConsoleMessage } from "../../structures/IConsoleMessage";
import type { IPlaygroundExecutionAttempt } from "./PlaygroundExecutionLifecycle";

/**
 * Collects what one Execute attempt prints and publishes it in batches.
 *
 * WARNING (samchon/ttsc#2826): publish only what is new, once per timer turn. A
 * copy of the whole list for each call made a loop that prints n lines copy
 * n²/2 references.
 *
 * An attempt prints until it is superseded, not until its program body returns,
 * because timers and promises of the program run later (samchon/ttsc#2825).
 *
 * @evidence contracts/common.md#principled-implementation The attempt decides both when a message is taken and when its batch is published, so a superseded program can add nothing. A timer runs after every promise callback that is already due, which joins the messages of an asynchronous loop too.
 * @evidence contracts/common.md#clear-and-simple-design This class owns the messages between two publications; the shell owns the shown list.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every message of a current attempt is published in order, and none is dropped to save work.
 * @evidence contracts/common.md#meaningful-documentation Native prose names both faults that the batch and the lifetime prevent.
 */
export class PlaygroundConsole {
  private pending: IConsoleMessage[] = [];

  /**
   * @param attempt The attempt whose program prints here.
   * @param append Receives each batch, which the shell adds to what it shows.
   */
  public constructor(
    private readonly attempt: Pick<IPlaygroundExecutionAttempt, "isCurrent">,
    private readonly append: (messages: IConsoleMessage[]) => void,
  ) {}

  /**
   * Take one console call.
   *
   * @evidence contracts/common.md#principled-implementation The first message of an empty batch starts its timer, so no batch waits without one and none starts two.
   * @evidence contracts/common.md#clear-and-simple-design One method serves every console level.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A superseded attempt is refused by its own state.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the operation.
   */
  public push(type: IConsoleMessage["type"], args: unknown[]): void {
    if (!this.attempt.isCurrent()) return;
    this.pending.push({ type, value: args });
    if (this.pending.length === 1)
      setTimeout(() => {
        const messages = this.pending;
        this.pending = [];
        if (this.attempt.isCurrent()) this.append(messages);
      }, 0);
  }
}
