/**
 * The index of the first character at or after `from` that is neither white
 * space nor part of a comment.
 *
 * WARNING: do not write this as one regular expression. A line comment repeated
 * inside a group matches a line of slashes in exponentially many ways, and
 * banners made of slashes are common.
 *
 * @param text JavaScript text.
 * @param from An index outside any token.
 * @param blocks False if a prior search found no more block terminators.
 * @returns The index, or the text's length. A block comment without an end is
 *   not skipped.
 * @evidence contracts/common.md#principled-implementation White space, a line comment up to a line terminator and a closed block comment are JavaScript's trivia, taken one after another.
 * @evidence contracts/common.md#clear-and-simple-design One loop serves every reader that looks past comments.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unclosed comment stops the scan instead of being guessed closed.
 * @evidence contracts/common.md#meaningful-documentation The warning says why no single expression replaces the loop.
 * @evidence contracts/portability.md#os-neutral-implementation JavaScript's line terminators decide, whichever system wrote the text.
 * @evidence contracts/performance.md#efficient-algorithms Each character is read once, and the loop turns once per comment.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure scan of its argument.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function skipComments(
  text: string,
  from: number,
  blocks = true,
): number {
  for (let at = from; ; ) {
    at = endOf(/\s*/y, text, at);
    if (text.startsWith("//", at))
      at = endOf(/[^\r\n\u2028\u2029]*/y, text, at);
    else if (blocks && text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) return at;
      at = end + 2;
    } else return at;
  }
}

/** Where a sticky pattern that also matches nothing stops. */
function endOf(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  pattern.test(text);
  return pattern.lastIndex;
}
