import assert from "node:assert/strict";
import path from "node:path";

import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a wildcard alias is reported once for all deliveries, and a regular
 * expression is left out in silence.
 *
 * Aliases are read again for each module. A notice for each one would bury the
 * output of a build, and none at all hides why an import does not resolve.
 *
 * 1. Translate a wildcard alias, a regular expression and a plain alias twice.
 * 2. Assert the plain one is translated both times, and one notice names the
 *    wildcard alias.
 *
 * @evidence contracts/testing.md#behavioral-verification createAliasPaths runs as each delivery calls it, and its notices are gathered through its parameter.
 * @evidence contracts/testing.md#independent-expectations The notice is written out whole. A host adds regular expressions by itself, so a user cannot act on a notice about one.
 * @evidence contracts/testing.md#distinguishing-cases A first against a second delivery, and an alias that is reported beside one that is not and one that is translated.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files. No other unit translates this alias name, because the process remembers what it reported.
 */
export function test_an_alias_paths_cannot_express_is_told_once(): void {
  const target = path.resolve("/alias-notice/library");
  const notices: string[] = [];
  const ledger = new TestFailureLedger();
  for (const delivery of ["the first delivery", "the second delivery"]) {
    ledger.row(delivery, () => {
      assert.deepEqual(
        createAliasPaths(
          [
            { find: "@glob/*", replacement: target },
            { find: /^~/, replacement: target },
            { find: "@lib", replacement: target },
          ],
          (text) => void notices.push(text),
        ),
        {
          "@lib": [target.replace(/\\/g, "/")],
          "@lib/*": [path.join(target, "*").replace(/\\/g, "/")],
        },
        delivery,
      );
      assert.deepEqual(
        notices,
        [
          'ttsc: the Vite alias "@glob/*" was not forwarded to the compile, because a "paths" key already reads "*" as its own wildcard. Declare it in your tsconfig\'s "paths" if ttsc must resolve through it.\n',
        ],
        delivery,
      );
    });
  }
  ledger.throwIfFailed("untranslatable alias delivery rows failed");
}
