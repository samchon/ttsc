import assert from "node:assert/strict";

import { isClosingLineComment } from "../../../../../packages/ttsc/src/launcher/internal/isClosingLineComment";

/**
 * Verifies that the shape of the last line proves a comment only where no
 * literal can hold it.
 *
 * A source-map comment is read without a parser when this holds. A text taken
 * for a comment by mistake would be cut out of a string of the program.
 *
 * 1. Ask about a comment at the start of the text, on a line of its own after each
 *    line terminator of JavaScript, and behind blanks.
 * 2. Ask about one behind code, and about ones that hold a quote or close a block
 *    comment.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate answers for each text.
 * @evidence contracts/testing.md#independent-expectations JavaScript ends a line at four characters. A quote or the end of a block comment behind the candidate can close a literal or comment that began before it.
 * @evidence contracts/testing.md#distinguishing-cases Every terminator, a tab and a space stand beside code on the same line, and each of the three quotes beside a plain name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over texts; it reads no file and starts no process.
 */
export function test_a_closing_line_comment_needs_a_line_of_its_own(): void {
  const comment = "//# sourceMappingURL=main.js.map";
  for (const [before, after, expected] of [
    // 1.
    ["", comment, true],
    ["run();\n", comment, true],
    ["run();\r\n", comment, true],
    ["run();\r", comment, true],
    ["run();\u2028", comment, true],
    ["run();\u2029", comment, true],
    ["run();\n \t ", comment, true],
    [" \t", comment, true],
    // 2.
    ["run();", comment, false],
    ["run(); ", comment, false],
    ["run();\n", `${comment}"`, false],
    ["run();\n", `${comment}'`, false],
    ["run();\n", `${comment}\``, false],
    ["/*\n", `${comment} */`, false],
  ] as const)
    assert.equal(
      isClosingLineComment(before + after, before.length),
      expected,
      JSON.stringify(before + after),
    );
}
