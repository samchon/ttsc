import assert from "node:assert/strict";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies Go package metadata streams retain independent records and errors.
 *
 * Go emits adjacent JSON objects rather than an array. Braces and escaped
 * quotes inside diagnostics must not split a record or hide package errors.
 *
 * 1. Parse whitespace, adjacent records and escaped diagnostic content.
 * 2. Reject malformed framing and invalid package field shapes.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual metadata parser and compares complete records; malformed streams and invalid field types throw.
 * @evidence contracts/testing.md#independent-expectations Literal JSON records establish expected values; the expected diagnostic is preserved byte-for-byte after JSON decoding.
 * @evidence contracts/testing.md#distinguishing-cases Owns adjacent and whitespace-separated records, nested Error, braces and escaped quotes/backslashes in strings, empty stream, incomplete/trailing/non-object JSON and invalid scalar/file/error fields. What a record makes of a source belongs to test_native_source_classification_takes_the_package_go_selected.
 * @evidence contracts/testing.md#execution-ownership Imports the authored parser directly; no process, filesystem fixture, compiler preparation or native artifact is involved.
 */
export function test_native_source_packages_frames_go_metadata(): void {
  const first = { Dir: "native/path", Name: "library", GoFiles: ["actual.go"] };
  const second = {
    Dir: "another/path",
    Name: "main",
    Error: {
      Err: 'found {package} "main" beside \\library',
    },
  };
  assert.deepEqual(
    NativeSourcePackages.parse(
      ` \n${JSON.stringify(first)}${JSON.stringify(second)}\t`,
    ),
    [first, second],
  );
  assert.deepEqual(NativeSourcePackages.parse(" \r\n\t"), []);
  const ledger = new TestFailureLedger();
  for (const text of [
    "[]",
    "null",
    "{}junk",
    "{",
    '{"Dir":',
    '{"Name":7}',
    '{"GoFiles":"actual.go"}',
    '{"CgoFiles":[1]}',
    '{"Error":null}',
    '{"Error":{}}',
  ])
    ledger.row(text, () =>
      assert.throws(() => NativeSourcePackages.parse(text), Error),
    );
  ledger.throwIfFailed("a malformed record was read");
}
