import assert from "node:assert/strict";
import path from "node:path";
import vm from "node:vm";

import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an alias entry whose `find` is neither a string nor a `RegExp` is
 * ignored, and leaves every later alias in force.
 *
 * The aliases come from a configuration that JavaScript wrote, so any value can
 * stand in `find`. A build must not end because of an entry that matches no
 * import, and such an entry must not hide the next one.
 *
 * 1. Put each foreign value before two string aliases.
 * 2. Assert the paths equal those of the string aliases alone, and do the same for
 *    an empty text, which is also dropped without a notice.
 * 3. Put a pattern of this realm there, and assert it hides the name it matches.
 *
 * @evidence contracts/testing.md#behavioral-verification createAliasPaths translates one authored alias list for each foreign value.
 * @evidence contracts/testing.md#independent-expectations Vite matches a specifier by a string or by an instance of its own RegExp, so any other value matches nothing.
 * @evidence contracts/testing.md#distinguishing-cases Absent, null, numeric and object values and a pattern of another realm lie before the same aliases, and a pattern of this realm is the entry that does match.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored values. No file is read.
 */
export function test_alias_paths_ignore_an_entry_vite_cannot_match(): void {
  const target = path.resolve("src").replace(/\\/g, "/");
  const declared = [
    { find: "@x", replacement: target },
    { find: "@y", replacement: target },
  ];
  const own = {
    "@x": [target],
    "@x/*": [`${target}/*`],
    "@y": [target],
    "@y/*": [`${target}/*`],
  };
  const ledger = new TestFailureLedger();
  const foreign: [string, unknown][] = [
    ["undefined", undefined],
    ["null", null],
    ["a number", 1],
    ["an object", { source: "^@x" }],
    ["a pattern of another realm", vm.runInNewContext("/^@x/")],
  ];
  for (const [name, find] of foreign)
    ledger.row(name, () =>
      assert.deepEqual(
        createAliasPaths([{ find, replacement: target }, ...declared]),
        own,
      ),
    );
  // A key of `paths` cannot be empty, so this entry has no translation.
  ledger.row("an empty text", () =>
    assert.deepEqual(
      createAliasPaths(
        [{ find: "", replacement: target }, ...declared],
        (text) => assert.fail(text),
      ),
      own,
    ),
  );
  ledger.row("a pattern of this realm", () =>
    assert.deepEqual(
      createAliasPaths([{ find: /^@x/, replacement: target }, ...declared]),
      { "@y": [target], "@y/*": [`${target}/*`] },
    ),
  );
  ledger.throwIfFailed("an alias entry was read in another way");
}
