import assert from "node:assert/strict";

import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an option that ttsx appends to `NODE_OPTIONS` is read by Node,
 * whatever the user wrote there.
 *
 * Node stops at a token of blanks. An option appended behind one would be
 * ignored in silence, and the program would run without the preloads of ttsx.
 *
 * 1. Append to no value and to one of blanks alone, which leaves the option.
 * 2. Append to values that Node reads to their end, which stay as they are.
 * 3. Append to values that Node stops in, which are written again up to there.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls TtsxNodeOptions.append, which gives the program its options.
 * @evidence contracts/testing.md#independent-expectations Every resulting value is a literal.
 * @evidence contracts/testing.md#distinguishing-cases A blank at the end, a token of blanks, blanks inside quotes and an open quote are told apart.
 * @evidence contracts/testing.md#execution-ownership A pure function in process; no Node starts.
 */
export function test_an_appended_node_option_is_read_after_any_value(): void {
  const ledger = new TestFailureLedger();
  for (const [value, expected] of [
    [undefined, "--ttsx"],
    [" \n", "--ttsx"],
    ["--title 'a", "--title 'a --ttsx"],
    ["--user\n", "--user\n --ttsx"],
    ["--user \n", '"--user" --ttsx'],
    ["--title C:\\a \t --ignored", '"--title" "C:\\\\a" --ttsx'],
    ['--title "a \n b"', '--title "a \n b" --ttsx'],
    ['"--unterminated \n', '"--unterminated \n --ttsx'],
  ] as const)
    ledger.row(JSON.stringify(value) ?? "no value", () =>
      assert.equal(TtsxNodeOptions.append(value, "--ttsx"), expected),
    );
  ledger.throwIfFailed("an appended option is not read");
}
