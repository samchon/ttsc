import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { describeError } from "../../../../packages/playground/src/compiler/internal/describeError";
import { normalizeError } from "../../../../packages/playground/src/compiler/normalizeError";

/**
 * Verifies the playground shows the message of whatever was thrown (#4015).
 *
 * A remote call is rejected with a record of the worker's error. The dialog of
 * the dependencies and the boot screen printed that record with its stack.
 *
 * 1. Describe an error, and the record that the worker sends in its place.
 * 2. Describe a string, records without a message, and values that have no JSON.
 *
 * @evidence contracts/testing.md#behavioral-verification The worker, the dialog, the boot screen, the diagnostics and the notice of Execute take their text from this function.
 * @evidence contracts/testing.md#independent-expectations Each row authors the value and the literal text. The record is made by the function that the worker uses.
 * @evidence contracts/testing.md#distinguishing-cases The record carries a stack beside its message. An empty message says nothing, so the name of the error stands. JSON has no answer for `undefined`, and refuses a cycle.
 * @evidence contracts/testing.md#execution-ownership A source unit that calls one pure function.
 */
export const test_playground_describes_every_thrown_value_by_one_rule =
  (): void => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const failures = new TestFailureLedger();
    for (const [name, value, expected] of [
      ["an error", new TypeError("fetch failed"), "fetch failed"],
      [
        "the record of an error",
        normalizeError(new TypeError("fetch failed")),
        "fetch failed",
      ],
      ["an error without a message", new TypeError(), "TypeError"],
      ["a string", "wasm trapped", "wasm trapped"],
      ["a record without a message", { status: 503 }, '{"status":503}'],
      ["a message that is no text", { message: 503 }, '{"message":503}'],
      ["null", null, "null"],
      ["undefined", undefined, "undefined"],
      ["a cycle", cycle, "[object Object]"],
    ] as const)
      failures.row(name, () => assert.equal(describeError(value), expected));
    failures.throwIfFailed("a thrown value is described wrongly");
  };
