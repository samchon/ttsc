import assert from "node:assert/strict";

import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a waiter doubles its pause from 20 ms and never waits longer than
 * 250 ms between two looks.
 *
 * A short compile should be adopted at once, and a long one should not cost
 * each waiter fifty looks a second. A pause without a bound would leave a
 * finished result unused.
 *
 * 1. Hold the lock of a state by a first claim.
 * 2. Claim the state again, and release the lock at the seventh pause.
 *
 * @evidence contracts/testing.md#behavioral-verification A real claim waits at the lock of another one and hands each pause to the test.
 * @evidence contracts/testing.md#independent-expectations Four doublings of 20 are below 250, and the three pauses after them are the literal bound.
 * @evidence contracts/testing.md#distinguishing-cases Pauses that grow against pauses that stay, and a held against a released lock.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The pause is supplied, so no timer runs.
 */
export async function test_a_waiter_pauses_longer_up_to_a_bound(): Promise<void> {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const holder = await store.refuse(identity, state);
  assert.ok(holder?.kind === "compile");
  const pauses: number[] = [];
  const claim = await store.refuse(identity, state, {
    pause: async (milliseconds) => {
      pauses.push(milliseconds);
      if (pauses.length === 7) holder.release();
    },
  });
  if (claim?.kind === "compile") claim.release();
  assert.equal(claim?.kind, "compile");
  assert.deepEqual(pauses, [20, 40, 80, 160, 250, 250, 250]);
}
