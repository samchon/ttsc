import assert from "node:assert/strict";
import type fs from "node:fs";

import { listCompilerEntries } from "../../../../../packages/ttsc/src/compiler/internal/input/listCompilerEntries";

/**
 * Verifies the names of a directory come in the order Go lists them.
 *
 * Go compares the bytes of UTF-8 and JavaScript the units of UTF-16. Both agree
 * until a character beyond the basic plane meets one near its end. A replayed
 * listing in another order would look like a changed directory.
 *
 * 1. List names of the basic plane, and names with a surrogate pair among them.
 * 2. Compare each list with the authored byte order.
 *
 * @evidence contracts/testing.md#behavioral-verification The production listing sorts names a supplied reader gives in reverse.
 * @evidence contracts/testing.md#independent-expectations The order follows from the first bytes of UTF-8, which are named beside each character.
 * @evidence contracts/testing.md#distinguishing-cases Names both orders agree on, and a pair they do not agree on, for files and directories.
 * @evidence contracts/testing.md#execution-ownership One in-process call per list over supplied entries.
 */
export function test_compiler_entries_follow_the_compilers_byte_order(): void {
  const list = (names: readonly string[], directory: boolean) => {
    const listed = listCompilerEntries("/authored", {
      readdir: () =>
        names.toReversed().map(
          (name) =>
            ({
              isDirectory: () => directory,
              isFile: () => !directory,
              isSymbolicLink: () => false,
              name,
            }) as fs.Dirent,
        ),
      stat: () => assert.fail("no link is followed"),
    });
    return directory ? listed?.directories : listed?.files;
  };
  for (const ordered of [
    // 41, 5F, 61, C3, EF
    ["A", "_", "a", "\u00e9", "\uff21"],
    // 61, EF, F0
    ["a", "\uff21", "\u{1f600}"],
  ])
    for (const directory of [true, false])
      assert.deepEqual(list(ordered, directory), ordered);
}
