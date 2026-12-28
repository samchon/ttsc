/**
 * Say in one text what a thrown value reports.
 *
 * A remote call of tgrid is rejected with a record of `name`, `message` and
 * `stack` instead of an `Error`, so the message counts and not the class. A
 * value without a message is shown by the sentence of the caller, if it has
 * one. Otherwise it is shown as JSON, and one without JSON, such as
 * `undefined`, by its own text.
 *
 * @evidence contracts/common.md#principled-implementation Anything can be thrown, so each kind of value has an answer, and the stack never stands where a message exists.
 * @evidence contracts/common.md#clear-and-simple-design One function serves the worker, the dialog, the boot screen and the diagnostics, which show the same rejections.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A message of the value always wins; a fixed sentence stands only where the caller gives one.
 * @evidence contracts/common.md#meaningful-documentation The native prose names the record of tgrid and the order of the answers.
 */
export function describeError(error: unknown, sentence?: string): string {
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  if (typeof message === "string" && message !== "") return message;
  if (sentence !== undefined) return sentence;
  if (error instanceof Error) return String(error);
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}
