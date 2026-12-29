import assert from "node:assert/strict";

import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { withdrawTtscTransformGenerations } from "../../../../../packages/unplugin/src/core/transform/cache/withdrawTtscTransformGenerations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies that a pending delivery cannot start work in the next cache session
 * (samchon/ttsc#3462).
 *
 * 1. Reset during a compile with two deliveries waiting for its answer.
 * 2. Reset before dispatch, then request the same source in a fresh session.
 * 3. Withdraw a pending generation within that session and let it retry.
 *
 * @evidence contracts/testing.md#behavioral-verification Real routing, capture and delivery run against a supplied compiler. Its calls expose both the compile count and lease owner.
 * @evidence contracts/testing.md#independent-expectations A gate controls when the first compile returns. The explicit resets determine which deliveries may still populate the cache.
 * @evidence contracts/testing.md#distinguishing-cases Joined and initiating deliveries end together. An immediate reset prevents dispatch. Ordinary withdrawal retries with the same owner.
 * @evidence contracts/testing.md#execution-ownership One temporary project runs in process. The test releases the compiler gate and resets all caches in finally.
 */
export async function test_transform_reset_ends_pending_delivery(): Promise<void> {
  const project = createSuppliedCompilerProject();
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  project.answer = async () => {
    start();
    await gate;
    return project.compiled();
  };
  try {
    const pending = Promise.allSettled([
      project.request("a.ts"),
      project.request("b.ts"),
    ]);
    await started;
    resetTtscTransformCache(project.cache);
    finish();
    const answers = await pending;
    const first = project.asked();
    assert.equal(first.length, 1, "reset caused a second capture");
    assert.equal(project.cache.size, 0);
    const ledger = new TestFailureLedger();
    for (const [index, answer] of answers.entries()) {
      ledger.row(`pending delivery ${index}`, () => {
        assert.equal(answer.status, "rejected");
        assert.equal(answer.reason.name, "AbortError");
      });
    }
    ledger.throwIfFailed("reset pending delivery settlement rows failed");
    const previous = first[0]!.reuse?.lease;
    assert.ok(previous);

    const stale = project.request("a.ts");
    resetTtscTransformCache(project.cache);
    const fresh = project.request("a.ts");
    await assert.rejects(stale, { name: "AbortError" });
    const expected = "/* compiled */ " + project.read("a.ts");
    assert.equal(await fresh, expected);
    const next = project.asked();
    assert.equal(next.length, 1);
    const owner = next[0]!.reuse?.lease;
    assert.ok(owner);
    assert.notEqual(owner, previous);

    withdrawTtscTransformGenerations(project.cache);
    const retry = project.request("a.ts");
    withdrawTtscTransformGenerations(project.cache);
    assert.equal(await retry, expected);
    const repeated = project.asked();
    assert.equal(repeated.length, 2);
    const retryLedger = new TestFailureLedger();
    for (const [index, call] of repeated.entries()) {
      retryLedger.row(`withdrawn retry call ${index}`, () => {
        assert.equal(call.reuse?.lease, owner);
      });
    }
    retryLedger.throwIfFailed("withdrawn retry lease rows failed");
  } finally {
    finish();
    project.release();
  }
}
