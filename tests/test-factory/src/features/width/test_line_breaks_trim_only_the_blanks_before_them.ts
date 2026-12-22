import assert from "node:assert/strict";
import vm from "node:vm";

import {
  type Doc,
  concat,
  hardline,
  printDocToString,
  raw,
} from "../../../../../packages/factory/src/internal/doc";

/**
 * Verifies a line break removes the layout blanks right before it, and nothing
 * else, in one step per removed blank.
 *
 * A generated literal can hold a long run of blanks. A pattern anchored at the
 * end read that run again from each of its blanks, so printing one line took
 * the square of its length.
 *
 * 1. Break lines behind text, behind fragments of blanks alone and behind raw
 *    text.
 * 2. Break a line behind text with a million blanks inside, within a limit that a
 *    repeated reading cannot keep.
 *
 * @evidence contracts/testing.md#behavioral-verification printDocToString lays out authored documents and returns the text.
 * @evidence contracts/testing.md#independent-expectations Each expected text is written by hand from the rule that layout blanks before a break vanish and raw text stays.
 * @evidence contracts/testing.md#distinguishing-cases Spaces, tabs, several fragments, a line of blanks alone, a no-break space, raw text and blanks inside the text.
 * @evidence contracts/testing.md#execution-ownership A pure call in process; the virtual machine only interrupts a layout that does not end.
 */
export const test_line_breaks_trim_only_the_blanks_before_them = (): void => {
  const print = (...parts: Doc[]): string =>
    printDocToString(concat(parts), {
      printWidth: 80,
      newLine: "\n",
      indent: "  ",
    });
  for (const [parts, expected] of [
    [["a", hardline, "b"], "a\nb"],
    [["a \t ", hardline, "b "], "a\nb "],
    [["a ", " ", "\t", hardline], "a\n"],
    [[" \t", hardline, "b"], "\nb"],
    [["a \u00a0", hardline], "a \u00a0\n"],
    [["a", raw(" x "), hardline], "a x \n"],
    [["a", raw(" "), "  ", hardline], "a \n"],
  ] as [Doc[], string][])
    assert.equal(print(...parts), expected, JSON.stringify(parts));

  const text = `"${" ".repeat(1_000_000)}"`;
  assert.equal(
    vm.runInNewContext(
      "run()",
      { run: () => print(text, " ", hardline, "b") },
      { timeout: 30_000 },
    ),
    `${text}\nb`,
  );
};
