import assert from "node:assert/strict";

import { WindowsCommandLine } from "../../../../../packages/ttsc/src/system/process/WindowsCommandLine";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a quoted argument of Windows keeps every character (#4029).
 *
 * A program splits its command line by itself. A backslash in front of the
 * closing quote would take the quote into the argument.
 *
 * 1. Quote arguments that hold a space, a quote, and backslashes in front of a
 *    quote, at the end and elsewhere.
 * 2. Read the switches that stand in front of a command of `cmd.exe`.
 *
 * @evidence contracts/testing.md#behavioral-verification The starts of a Go wrapper and of the editor's server take the quotes and the switches from here.
 * @evidence contracts/testing.md#independent-expectations The texts are literals. The C runtime of Microsoft documents the backslashes, and the help of cmd.exe the switches.
 * @evidence contracts/testing.md#distinguishing-cases A backslash elsewhere stays single, and the one at the end must not take the closing quote.
 * @evidence contracts/testing.md#execution-ownership A source unit without files and processes.
 */
export function test_windows_command_line_keeps_every_character(): void {
  const failures = new TestFailureLedger();
  for (const [argument, expected] of [
    ["", '""'],
    ["init", '"init"'],
    ["a b", '"a b"'],
    ['say "x"', '"say \\"x\\""'],
    ["C:\\a\\b", '"C:\\a\\b"'],
    ["C:\\a\\", '"C:\\a\\\\"'],
    ['a\\"b', '"a\\\\\\"b"'],
  ] as const)
    failures.row(`argument ${argument}`, () =>
      assert.equal(WindowsCommandLine.quote(argument), expected),
    );
  failures.row("the switches of cmd.exe", () =>
    assert.deepEqual(WindowsCommandLine.SWITCHES, ["/d", "/v:off", "/s", "/c"]),
  );
  failures.throwIfFailed("a command line loses a character");
}
