/**
 * Whether the text from `start` to the end of a module is a line comment by its
 * shape alone, so that no lexer has to read the module before it.
 *
 * The comment must stand on a line of its own. A template literal or a block
 * comment can hold such a line too, but it has to end after it, by a backtick
 * or a comment end. A continued string has to end after it as well, and a
 * regular expression cannot reach another line. Text without any of those ends
 * is therefore a comment, or the module has no valid syntax. A `false` answer
 * proves nothing, and the caller reads the module.
 *
 * @param source The module's text, with nothing but space after the candidate.
 * @param start Where the two slashes of the candidate begin.
 * @evidence contracts/common.md#principled-implementation Every literal and comment that can contain a line break needs a closing token, and the answer is true only when none follows the start of the candidate's line.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves the two readers of a closing source-map comment, which each keep their own complete reading for the other texts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Text that could close a literal gets no guess; the caller's lexer or parser decides it.
 * @evidence contracts/common.md#meaningful-documentation The prose gives the reason a shape can prove a comment and what a false answer leaves open.
 * @evidence contracts/portability.md#os-neutral-implementation JavaScript's line terminators decide, whichever system wrote the text.
 * @evidence contracts/performance.md#efficient-algorithms It reads the candidate's own line and nothing before it.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer costs less than keeping it.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate keeps nothing.
 */
export function isClosingLineComment(source: string, start: number): boolean {
  let before = start - 1;
  while (source[before] === " " || source[before] === "\t") before--;
  if (before >= 0 && !/[\r\n\u2028\u2029]/.test(source[before]!)) return false;
  return !/["'`]|\*\//.test(source.slice(start + 2));
}
