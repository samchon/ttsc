/**
 * The latest text of the editor and the number of its changes.
 *
 * The shell reads both between renders, where React state may still be older. A
 * version tells whether work started for a text is still wanted.
 *
 * @evidence contracts/common.md#principled-implementation Text and version change together, so a captured version identifies the text it was captured with.
 * @evidence contracts/common.md#clear-and-simple-design This class decides whether an update is a change and runs the work of a change; the shell says what that work is.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Equality of the whole text decides, not the control that sent it.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why the values live outside React state.
 */
export class PlaygroundSource {
  private changes = 0;

  /** @param latest The text shown first. */
  public constructor(private latest: string) {}

  /** Text of the last change, or the first text. */
  public get text(): string {
    return this.latest;
  }

  /** Number of changes so far. A version never returns to an earlier value. */
  public get version(): number {
    return this.changes;
  }

  /**
   * Take a new text and run `onChange` if it differs from the latest one.
   *
   * WARNING (samchon/ttsc#3623): whatever cancels work for the old text belongs
   * into `onChange`. React runs no effect for the text it already holds, so
   * nothing would start the cancelled compile again.
   *
   * @param next The text the editor, an example, reset or a shared link gives.
   * @param onChange Runs after the text and the version have changed.
   * @evidence contracts/common.md#principled-implementation An equal text keeps the version, so running work for it stays current.
   * @evidence contracts/common.md#clear-and-simple-design One method decides for typing, examples, reset and a shared link.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller gets no decision that it could ignore, and restarts no compile that it cancelled.
   * @evidence contracts/common.md#meaningful-documentation Native prose names the fault that work outside the callback causes.
   */
  public update(next: string, onChange: () => void): void {
    if (next === this.latest) return;
    this.latest = next;
    ++this.changes;
    onChange();
  }
}
