import assert from "node:assert/strict";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";

/**
 * Verifies a request releases its resources once every command certainly ended,
 * and nothing after it lost the answer of one.
 *
 * A folder removed under a running Go build breaks that build, and a second
 * command beside a lost one would hide it (samchon/ttsc#1628).
 *
 * 1. Release before a command, during it and after its end. Announce a second
 *    command during the first.
 * 2. Lose a command: a release does nothing and a further command is refused. A
 *    nested request and the one after it are not concerned, also when a request
 *    throws.
 * 3. Refuse a release, alone, after an earlier failure and after a thrown
 *    `undefined`: the owner of the request and the caller get the same error.
 *
 * @evidence contracts/testing.md#behavioral-verification The production namespace runs with callbacks that record their calls, inside the ledger of the shipped synchronous owner.
 * @evidence contracts/testing.md#independent-expectations The case alone decides which command ended, so it knows which releases may run; the errors are compared by identity.
 * @evidence contracts/testing.md#distinguishing-cases A running, ended and lost command, a nested and a later request, and a refused release with and without an earlier failure differ in one fact each.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and touches no file.
 */
export function test_sourcenativeretirement_releases_nothing_a_lost_command_may_read(): void {
  const released: string[] = [];
  const release = (name: string): void =>
    SourceNativeRetirement.release(() => void released.push(name));
  const refused = /earlier native command has not certainly ended/;

  SourceNativeRetirement.run(() => {
    release("before");
    SourceNativeRetirement.begin();
    assert.equal(SourceNativeRetirement.canRelease(), false);
    release("during");
    assert.throws(() => SourceNativeRetirement.begin(), refused);
    SourceNativeRetirement.settle();
    assert.equal(SourceNativeRetirement.canRelease(), true);
    release("after");
    SourceNativeRetirement.begin();
    SourceNativeRetirement.settle();
  });
  assert.deepEqual(released, ["before", "after"]);

  released.length = 0;
  const failure = new Error("authored request failure");
  assert.throws(
    () =>
      SourceNativeRetirement.run(() => {
        SourceNativeRetirement.begin();
        SourceNativeRetirement.run(() => {
          SourceNativeRetirement.begin();
          SourceNativeRetirement.settle();
          release("nested");
        });
        release("lost");
        assert.throws(() => SourceNativeRetirement.begin(), refused);
        throw failure;
      }),
    (error) => error === failure,
  );
  assert.equal(
    SourceNativeRetirement.run(() => {
      release("later");
      return "answer";
    }),
    "answer",
  );
  assert.deepEqual(released, ["nested", "later"]);

  const refusal = new Error("authored release refusal");
  for (const earlier of [undefined, { error: failure }, { error: undefined }]) {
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
    if (earlier === undefined) assert.equal(thrown, refusal);
    else {
      assert.ok(thrown instanceof AggregateError);
      assert.equal(thrown.errors.length, 2);
      assert.equal(thrown.errors[0], earlier.error);
      assert.equal(thrown.errors[1], refusal);
    }
  }
}
