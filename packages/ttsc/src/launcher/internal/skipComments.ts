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
 * @param scan For overlapping searches in source order, stop after the first
 *   step reaching `until`. Start `line` and `block` at -1 and reuse them only
 *   within this text. They remember the next line end and block terminator.
 * @returns The index, or the text's length. A block comment without an end is
 *   not skipped. A stopped search resumes at the returned index.
 * @evidence contracts/common.md#principled-implementation White space, a line comment up to a line terminator and a closed block comment are JavaScript's trivia, taken one after another.
 * @evidence contracts/common.md#clear-and-simple-design One loop serves every reader that looks past comments.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unclosed comment stops the scan instead of being guessed closed.
 * @evidence contracts/common.md#meaningful-documentation The warning says why no single expression replaces the loop.
 * @evidence contracts/portability.md#os-neutral-implementation JavaScript's line terminators decide, whichever system wrote the text.
 * @evidence contracts/performance.md#efficient-algorithms One step per comment. In source order, a line search and a block search each advance past their prior terminator before looking for another.
 * @evidence contracts/performance.md#reuse-equivalent-work Overlapping searches share a terminator until its start lies before the comment body. A missing terminator rules out later ones.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function skipComments(
  text: string,
  from: number,
  scan?: { until: number; line: number; block: number },
): number {
  for (let at = from; ; ) {
    if (scan && at >= scan.until) return at;
    at = endOf(/\s*/y, text, at);
    if (scan && at >= scan.until) return at;
    if (text.startsWith("//", at)) {
      at =
        scan && scan.line > at
          ? scan.line
          : endOf(/[^\r\n\u2028\u2029]*/y, text, at);
      if (scan) scan.line = at;
    } else if (text.startsWith("/*", at)) {
      const end =
        scan && scan.block >= at + 2
          ? scan.block
          : text.indexOf("*/", at + 2);
      if (scan) scan.block = end < 0 ? Infinity : end;
      if (end < 0 || end === Infinity) return at;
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
