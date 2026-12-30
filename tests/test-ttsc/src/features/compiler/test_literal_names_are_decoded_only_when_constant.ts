import assert from "node:assert/strict";

import { literalName } from "../../../../../packages/ttsc/src/compiler/internal/input/literalName";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a quoted name is decoded as JavaScript reads it, or kept as written.
 *
 * The text scan finds quoted names in prose as well. What is no constant string
 * must stay as written, so the compiler is asked about it.
 *
 * 1. Decode escapes and line ends of strings and templates.
 * 2. Keep a template with an expression and a literal that is no JavaScript.
 *
 * @evidence contracts/testing.md#behavioral-verification The production decoder answers each authored literal.
 * @evidence contracts/testing.md#independent-expectations The names follow from the escapes of the language and are written out.
 * @evidence contracts/testing.md#distinguishing-cases A string and a template differ in line ends, and a constant template differs from one with an expression.
 * @evidence contracts/testing.md#execution-ownership In-process calls over authored text.
 */
export function test_literal_names_are_decoded_only_when_constant(): void {
  const ledger = new TestFailureLedger();
  for (const [literal, expected] of [
    ['"./plain"', "./plain"],
    ['"./\\u0061\\x62"', "./ab"],
    ["'./it\\'s'", "./it's"],
    ["`one\r\ntwo\rthree`", "one\ntwo\nthree"],
    ["`./\\u0061`", "./a"],
    ["`./\\u0061/${name}`", "./\\u0061/${name}"],
    ['"./\\u00"', "./\\u00"],
  ] as const)
    ledger.row(literal, () =>
      assert.equal(literalName(literal, literal.slice(1, -1)), expected),
    );
  ledger.throwIfFailed("literal names");
}
