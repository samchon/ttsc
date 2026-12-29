/**
 * Whether a character ends a line in JavaScript.
 *
 * @evidence contracts/common.md#principled-implementation The four characters are the LineTerminator production of ECMAScript.
 * @evidence contracts/common.md#clear-and-simple-design The string reader and the lexer share this one test.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The Unicode separators count like the ASCII ones.
 * @evidence contracts/common.md#meaningful-documentation The summary names the language whose rule it is.
 */
export function isLineTerminator(character: string): boolean {
  return (
    character === "\n" ||
    character === "\r" ||
    character === "\u2028" ||
    character === "\u2029"
  );
}
