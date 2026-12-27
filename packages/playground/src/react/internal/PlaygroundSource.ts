/**
 * The latest text of the editor and the number of its changes.
 *
 * The shell reads both between renders, where React state may still be older. A
 * version tells whether work started for a text is still wanted.
 *
 * @evidence contracts/common.md#principled-implementation Text and version change together, so a captured version identifies the text it was captured with.
 * @evidence contracts/common.md#clear-and-simple-design This class owns the decision whether an update is a change; the shell owns the work that a change cancels.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Equality of the whole text decides, not the control that sent it.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why the values live outside React state.
 */
export class PlaygroundSource {
  private changes = 0;

  /** @param latest The text shown first. */
  public constructor(private latest: string) {}

  /**
   * Text of the last change, or the first text.
   *
   * @evidence contracts/common.md#principled-implementation The text of the last accepted update.
   * @evidence contracts/common.md#clear-and-simple-design A getter keeps the field private to update.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The text is returned as it was given.
   * @evidence contracts/common.md#meaningful-documentation The class comment defines the value.
   */
  public get text(): string {
    return this.latest;
  }

  /**
   * Number of changes so far.
   *
   * @evidence contracts/common.md#principled-implementation The count grows with each change and never returns to an earlier value.
   * @evidence contracts/common.md#clear-and-simple-design A getter keeps the field private to update.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Versions are compared for identity only.
   * @evidence contracts/common.md#meaningful-documentation The class comment defines the value.
   */
  public get version(): number {
    return this.changes;
  }

  /**
   * Take a new text and return whether it differs from the latest one.
   *
   * WARNING (samchon/ttsc#3623): cancel work only when this returns true. React
   * runs no effect for the text it already holds, so nothing would start the
   * cancelled compile again.
   *
   * @evidence contracts/common.md#principled-implementation An equal text keeps the version, so running work for it stays current.
   * @evidence contracts/common.md#clear-and-simple-design One method decides for typing, examples, reset and a shared link.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller receives the decision instead of restarting a compile it cancelled.
   * @evidence contracts/common.md#meaningful-documentation Native prose names the fault that ignoring the result causes.
   */
  public update(next: string): boolean {
    if (next === this.latest) return false;
    this.latest = next;
    ++this.changes;
    return true;
  }
}
