import assert from "node:assert/strict";

import { parseWindowsDirectoryCaseSensitivity } from "../../../../../packages/ttsc/src/internal/parseWindowsDirectoryCaseSensitivity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the status that `fsutil` prints is read in every locale, and never
 * from the name of a directory.
 *
 * Node receives the bytes in the code page of the console, and no portable
 * decoder exists. An English answer ends with its status. Any other answer is
 * compared with the answer about the volume root, which is always disabled. An
 * English word inside the path is no status.
 *
 * 1. Read both statuses in English and in opaque bytes, for ordinary names and for
 *    names that contain the words of a status.
 * 2. Ask about an opaque answer without a usable answer about the volume root:
 *    nothing is known.
 * 3. Read answers that are cut off, unframed or about something else: nothing is
 *    known.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual parser judges raw answers as sensitive, insensitive or unknown.
 * @evidence contracts/testing.md#independent-expectations English answers follow the message of the en-US resource of fsutil, `Case sensitive attribute on directory %1 is enabled/disabled.`. The bytes of the opaque answers are made up here, together with the status each one stands for.
 * @evidence contracts/testing.md#distinguishing-cases Each status crosses both forms and seven names, so a word taken from a path fails. A missing marker, an empty suffix and a short answer separate an unusable volume root from a usable one.
 * @evidence contracts/testing.md#execution-ownership The unit calls the parser with bytes in memory on every system. It starts no fsutil; the native unit for Windows asks the real one.
 */
export function test_windows_directory_case_sensitivity_parser_is_locale_independent(): void {
  const ledger = new TestFailureLedger();
  const expect = (
    name: string,
    output: Buffer | string,
    expected: boolean | undefined,
    volume?: Buffer,
  ): void =>
    ledger.row(name, () =>
      assert.equal(
        parseWindowsDirectoryCaseSensitivity(
          typeof output === "string" ? Buffer.from(output) : output,
          volume,
          "C:\\",
        ),
        expected,
      ),
    );
  const english = (directory: string, status: string): string =>
    `Case sensitive attribute on directory ${directory} is ${status}.`;
  /** The answer of a locale whose words are no ASCII. */
  const localized = (directory: string, sensitive: boolean): Buffer =>
    Buffer.concat([
      Buffer.from([0x81, 0x40, 0x82, 0x41]),
      Buffer.from(directory),
      Buffer.from(
        sensitive
          ? [0x92, 0x40, 0x93, 0x41, 0x0d, 0x0a]
          : [0x90, 0x40, 0x91, 0x41, 0x0d, 0x0a],
      ),
    ]);
  const volume = localized("C:\\", false);

  // 1.
  for (const name of [
    "ordinary",
    "enabled",
    "disabled",
    "EnAbLeD",
    "DiSaBlEd",
    "enabled disabled",
    "ordinary is enabled",
  ])
    for (const sensitive of [false, true]) {
      const status = sensitive ? "enabled" : "disabled";
      const directory = `C:\\workspace\\${name}`;
      const row = `${status}: ${name}`;
      expect(`English ${row}`, `${english(directory, status)}\r\n`, sensitive);
      const answer = localized(directory, sensitive);
      expect(`localized ${row}`, answer, sensitive, volume);
      expect(`localized without a volume root ${row}`, answer, undefined);
    }
  expect("the volume root", `${english("C:\\", "disabled")}\r\n`, false);
  expect(
    "a line feed and mixed case",
    `${english("C:\\disabled", "EnAbLeD")}\n`,
    true,
  );
  expect("no line end", english("C:\\enabled", "disabled"), false);

  // 2.
  const short = Buffer.from([0x81]);
  const unmarked = Buffer.from("no volume marker");
  expect("no marker of the root", short, undefined, unmarked);
  expect("nothing after the root", short, undefined, Buffer.from("C:\\"));
  expect("an answer that is too short", short, undefined, volume);

  // 3.
  for (const output of [
    "enabled",
    "disabled",
    "unavailable enabled",
    "C:\\workspace\\enabled",
    `${english("C:\\enabled", "unavailable")}\r\n`,
    "Case sensitive attribute on directory C:\\enabled is disabled",
    "unrelated message: disabled\r\n",
    `${english("C:\\disabled\r\n", "enabled")}\r\n`,
  ])
    expect(JSON.stringify(output), output, undefined);
  ledger.throwIfFailed("a status of fsutil was misread");
}
