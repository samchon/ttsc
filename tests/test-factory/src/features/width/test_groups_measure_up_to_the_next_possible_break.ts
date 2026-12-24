import assert from "node:assert/strict";

import {
  type Doc,
  concat,
  group,
  hardline,
  ifBreak,
  indent,
  line,
  printDocToString,
  raw,
} from "../../../../../packages/factory/src/internal/doc";

/**
 * Verifies a group stays on its line exactly when everything up to the next
 * possible break fits, and breaks when it holds a mandatory one.
 *
 * What fits is not the group alone: the text behind it and the indentation
 * before it use the same line.
 *
 * 1. Lay out each document at the width where the measured part matters.
 * 2. Lay out the same document one or two columns wider, where it fits.
 *
 * @evidence contracts/testing.md#behavioral-verification printDocToString lays out authored documents and returns the text.
 * @evidence contracts/testing.md#independent-expectations Each expected text is written by hand by counting its columns.
 * @evidence contracts/testing.md#distinguishing-cases Raw text, text behind the group, a break behind the group, indentation, a second group with a mandatory break and a broken group inside a flat alternative.
 * @evidence contracts/testing.md#execution-ownership A pure call in process.
 */
export const test_groups_measure_up_to_the_next_possible_break = (): void => {
  const pair = () => group(concat(["a", line, "b"]));
  const nested = () => indent(concat([hardline, pair()]));
  const rows: [string, number, Doc, string][] = [
    [
      "raw text counts",
      5,
      group(concat([raw("aaaaaa"), line, "b"])),
      "aaaaaa\nb",
    ],
    ["the text behind counts", 6, concat([pair(), "cccc"]), "a\nbcccc"],
    ["the text behind fits", 7, concat([pair(), "cccc"]), "a bcccc"],
    [
      "nothing counts behind a break",
      3,
      concat([pair(), line, "cccccccc"]),
      "a b\ncccccccc",
    ],
    ["indentation counts", 6, nested(), "\n    a\n    b"],
    ["indentation fits", 7, nested(), "\n    a b"],
    [
      "every group with a mandatory break breaks",
      80,
      concat([
        group(concat(["{", hardline, "a"])),
        group(concat(["[", hardline, "b", line, "]"])),
      ]),
      "{\na[\nb\n]",
    ],
    [
      "a broken group ends the measure",
      5,
      group(concat([ifBreak("", group(line, true)), "aaaaaaaa"])),
      "\naaaaaaaa",
    ],
  ];
  assert.deepEqual(
    rows.map(([name, printWidth, doc]) => [
      name,
      printDocToString(doc, { printWidth, newLine: "\n", indent: "    " }),
    ]),
    rows.map(([name, , , expected]) => [name, expected]),
  );
};
