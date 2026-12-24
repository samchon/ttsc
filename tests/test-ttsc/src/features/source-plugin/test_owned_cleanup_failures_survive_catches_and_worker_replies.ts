import assert from "node:assert/strict";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { serializeCompilerError } from "../../../../../packages/ttsc/src/internal/serializeCompilerError";
import { receiveCapabilityFailure } from "../../../../../packages/ttsc/src/plugin/internal/receiveCapabilityFailure";

/**
 * Verifies cleanup refusals survive discovery catches and worker transport.
 *
 * A requested abort or an ignored lookup rejection cannot certify clean owner
 * shutdown when an owned resource refused release. Ordinary discovery failure
 * remains distinct.
 *
 * 1. Catch a cleanup refusal under the actual task scope, and require the original
 *    error in the task ledger.
 * 2. Receive real compiler-error serialization with marked and ordinary replies,
 *    retaining only marked failures regardless of their error name.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls maintained release, OwnedSynchronousProcess.run, serializeCompilerError and receiveCapabilityFailure, asserting original failure references, restored aggregate causes and parent-ledger retention independently of caller rejection.
 * @evidence contracts/testing.md#independent-expectations Resource cleanup refusal must prevent a clean shutdown even when its immediate caller catches it; a semantic discovery error alone cannot imply resource loss. Original error references establish those expectations without deriving snapshots from implementation output.
 * @evidence contracts/testing.md#distinguishing-cases Marked aggregate versus unmarked legacy/false-marked discovery errors and an AbortError-named cleanup failure distinguish ownership from request semantics. The answers of the native supervisor are judged by test_owned_native_process_judges_every_answer_of_its_supervisor.
 * @evidence contracts/testing.md#execution-ownership One discoverable unit entry invokes owning operations with caller-owned callbacks and ledgers in one process. It starts no worker/native compiler or installed consumer and replaces no foreign method.
 */
export function test_owned_cleanup_failures_survive_catches_and_worker_replies(): void {
  const immediate = new Error("authored immediate resource refusal");
  const second = new Error("authored second resource refusal");
  const failures: unknown[] = [];
  OwnedSynchronousProcess.run(
    { cancel: new SharedArrayBuffer(4), failures },
    () => {
      assert.throws(
        () =>
          SourceNativeRetirement.release(() => {
            throw immediate;
          }),
        (error) => error === immediate,
      );
      assert.deepEqual(failures, [immediate]);
    },
  );
  const parent: Error[] = [];
  const aggregate = new AggregateError(
    [immediate, second],
    "worker cleanup refused",
    { cause: immediate },
  );
  const marked = receiveCapabilityFailure(
    { thrown: serializeCompilerError(aggregate), ownershipFailed: true },
    (error) => parent.push(error),
  );
  assert.deepEqual(parent, [marked]);
  assert.ok(marked instanceof AggregateError);
  assert.deepEqual(
    marked.errors.map((error: Error) => error.message),
    [immediate.message, second.message],
  );
  assert.equal((marked.cause as Error).message, immediate.message);
  for (const ownershipFailed of [undefined, false]) {
    const ordinary = receiveCapabilityFailure(
      {
        thrown: serializeCompilerError(new Error("ordinary discovery refusal")),
        ownershipFailed,
      },
      (error) => parent.push(error),
    );
    assert.equal(ordinary.message, "ordinary discovery refusal");
    assert.deepEqual(parent, [marked]);
  }
  const abortedCleanup = receiveCapabilityFailure(
    {
      thrown: { name: "AbortError", message: "resource cleanup refused" },
      ownershipFailed: true,
    },
    (error) => parent.push(error),
  );
  assert.equal(abortedCleanup.name, "AbortError");
  assert.deepEqual(parent, [marked, abortedCleanup]);
}
