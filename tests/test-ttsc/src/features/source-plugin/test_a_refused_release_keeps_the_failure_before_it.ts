import assert from "node:assert/strict";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that a refused release reports the failure before it as well,
 * because the refusal alone would hide why the request ended.
 *
 * 1. Refuse a release that follows no failure. The refusal is thrown itself.
 * 2. Refuse one that follows a failure, also a thrown `undefined`. Both are thrown
 *    in their order.
 * 3. In every row the owner of the request holds the error that the caller gets.
 *
 * @evidence contracts/testing.md#behavioral-verification The production release runs inside the ledger of the shipped synchronous owner, and both what it throws and what the ledger holds are read.
 * @evidence contracts/testing.md#independent-expectations The errors are authored and compared by identity.
 * @evidence contracts/testing.md#distinguishing-cases The rows differ in the earlier failure alone. A failure whose value is `undefined` contrasts with none.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; nothing starts and no file is touched. Which releases may run belongs to test_sourcenativeretirement_releases_nothing_a_lost_command_may_read.
 */
export function test_a_refused_release_keeps_the_failure_before_it(): void {
  const failure = new Error("authored request failure");
  const refusal = new Error("authored release refusal");
  const ledger = new TestFailureLedger();
  for (const [name, earlier] of [
    ["no failure before it", undefined],
    ["a failure before it", { error: failure }],
    ["a thrown undefined before it", { error: undefined }],
  ] as const)
    ledger.row(name, () => {
      const failures: unknown[] = [];
      let thrown: unknown;
      OwnedSynchronousProcess.run(
        { cancel: new SharedArrayBuffer(4), failures },
        () => {
          try {
            SourceNativeRetirement.release(() => {
              throw refusal;
            }, earlier);
          } catch (error) {
            thrown = error;
          }
        },
      );
      assert.equal(failures.length, 1);
      assert.equal(failures[0], thrown);
      if (earlier === undefined) return assert.equal(thrown, refusal);
      assert.ok(thrown instanceof AggregateError);
      assert.equal(thrown.errors.length, 2);
      assert.equal(thrown.errors[0], earlier.error);
      assert.equal(thrown.errors[1], refusal);
    });
  ledger.throwIfFailed("A refused release lost a failure");
}
