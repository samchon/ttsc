/**
 * Copy text and report whether the clipboard accepted it.
 *
 * `clipboard` is undefined on a page without a secure context, such as plain
 * HTTP. The write starts before the first await, because browsers accept it
 * only while they handle the user's click or key.
 *
 * @evidence contracts/common.md#principled-implementation The settled browser operation decides the answer; an absent clipboard and a refused permission are both a failed copy.
 * @evidence contracts/common.md#clear-and-simple-design One helper gives every copy button the same outcome while each keeps its own label and timer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Success is never assumed from starting the write, and a refusal is returned rather than swallowed.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the missing clipboard and the user-activation timing.
 */
export async function copyToClipboard(
  text: string,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
): Promise<boolean> {
  if (clipboard === undefined) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
