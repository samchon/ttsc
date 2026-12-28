import assert from "node:assert/strict";

import { WindowsCommandLine } from "../../../../../packages/ttsc/src/system/process/WindowsCommandLine";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a command line of Windows keeps every character of a name (#4029).
 *
 * `cmd.exe` looked for `C:\Program` when the folder of a tool was `C:\Program
 * Files`, because it had removed the quotes around the path.
 *
 * 1. Quote arguments that hold a space, a quote, and backslashes in front of a
 *    quote, at the end and elsewhere.
 * 2. Make the line that starts a program in a folder with a space, with
 *    arguments that hold each kind of special character.
 *
 * @evidence contracts/testing.md#behavioral-verification The start of the Go tool takes the quotes from here, and both benchmarks take the whole line.
 * @evidence contracts/testing.md#independent-expectations The texts are literals. The C runtime of Microsoft documents the backslashes, and the help of cmd.exe the switches and the special characters.
 * @evidence contracts/testing.md#distinguishing-cases A backslash elsewhere stays single, and the one at the end must not take the closing quote. The line begins with a quote that belongs to no name, because `/s` removes it. An equals sign ends a name in front of its arguments, as a space does.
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
  failures.row("the line of cmd.exe", () =>
    assert.deepEqual(
      WindowsCommandLine.shell("C:\\Program Files\\a&b=c\\uvx.cmd", [
        "init",
        "a b",
        "%PATH%",
        "!x!",
        'x&"y"',
        "C:\\a\\",
      ]),
      [
        "/d",
        "/v:off",
        "/s",
        "/c",
        [
          '"C:\\Program^ Files\\a^&b^=c\\uvx.cmd',
          '^"init^"',
          '^"a^ b^"',
          '^"^%PATH^%^"',
          '^"^!x^!^"',
          '^"x^&\\^"y\\^"^"',
          '^"C:\\a\\\\^""',
        ].join(" "),
      ],
    ),
  );
  failures.throwIfFailed("a command line loses a character");
}
