import { isLineTerminator } from "./isLineTerminator";

/**
 * Find the end of a quoted literal without reading its value: the closing
 * quote, the line terminator that cuts it, or the end of the source.
 *
 * @evidence contracts/common.md#principled-implementation An escaped character or line end never ends the literal, also not an escaped CRLF, and an unescaped line terminator always does.
 * @evidence contracts/common.md#clear-and-simple-design It answers only where the literal ends; readQuotedString owns its value.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A literal that never closes ends at its line instead of taking the code behind it.
 * @evidence contracts/common.md#meaningful-documentation The prose lists the three possible ends.
 */
export function skipQuoted(
  source: string,
  start: number,
  quote: string,
): number {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") {
      // An escaped CRLF is one line end, which the literal runs over.
      i += source.startsWith("\r\n", i + 1) ? 2 : 1;
      continue;
    }
    if (source[i] === quote || isLineTerminator(source[i]!)) return i;
  }
  return source.length;
}
