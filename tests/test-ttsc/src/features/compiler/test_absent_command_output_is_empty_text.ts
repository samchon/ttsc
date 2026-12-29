import assert from "node:assert/strict";

import { outputText } from "../../../../../packages/ttsc/src/compiler/internal/outputText";

/**
 * Verifies the output of a command that never started is empty text.
 *
 * Node answers null streams when a command cannot start. A report that printed
 * "null" would hide the reason of the failure.
 *
 * 1. Convert absent output, bytes that hold a character of several bytes, and
 *    text.
 *
 * @evidence contracts/testing.md#behavioral-verification The production conversion answers each kind of output.
 * @evidence contracts/testing.md#independent-expectations The bytes are written out as UTF-8 by hand.
 * @evidence contracts/testing.md#distinguishing-cases Absent output, empty bytes, other bytes and text are told apart.
 * @evidence contracts/testing.md#execution-ownership In-process calls that start nothing.
 */
export function test_absent_command_output_is_empty_text(): void {
  assert.equal(outputText(null), "");
  assert.equal(outputText(undefined), "");
  assert.equal(outputText(Buffer.alloc(0)), "");
  assert.equal(outputText(Buffer.from([0x61, 0xea, 0xb0, 0x80])), "a\uac00");
  assert.equal(outputText(" kept\r\n"), " kept\r\n");
}
