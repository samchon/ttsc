import assert from "node:assert/strict";
import fs from "node:fs";

import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";
import { createWatchingClock } from "../../internal/shared-compile/createWatchingClock";

/**
 * Verifies two waiters that reclaim one abandoned lock end with one holder,
 * whose lock the other puts back and waits for.
 *
 * Both judged the same owner abandoned. The slower one would otherwise remove
 * the lock that the faster one had just taken, and both would compile
 * (samchon/ttsc#1515).
 *
 * 1. Let two waiters move one silent lock, the second only after the first holds
 *    a lock of its own.
 * 2. Require the second to put that lock back and to look again.
 * 3. Release the first, and require the second to take the lock.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims move real folders. Only the order of their two moves is set, by a rename that waits.
 * @evidence contracts/testing.md#independent-expectations One lock has one holder, so the owner file keeps the bytes of the first until its release and has other bytes afterwards.
 * @evidence contracts/testing.md#distinguishing-cases The waiter that moves the abandoned lock against the one that moves its successor's.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The supplied clock stops with the first takeover, so the new holder is never suspected.
 */
export async function test_two_reclaimers_of_one_lock_end_with_one_holder(): Promise<void> {
  const { acquire, dispose, hold, lock, owner } = await createLockClaims();
  const both = Promise.withResolvers<void>();
  const taken = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const settled: string[] = [];
  let moves = 0;
  let looks = 0;
  const io: typeof fs.promises = {
    ...fs.promises,
    rename: async (from, to) => {
      if (from === lock) {
        if (++moves === 1) await both.promise;
        else {
          both.resolve();
          await taken.promise;
        }
      }
      await fs.promises.rename(from, to);
    },
  };
  const steady = createWatchingClock(() => 1_000);
  const clock = {
    now: steady.now,
    pause: async () => {
      if (settled.length === 0) await steady.pause();
      else if (++looks === 3) await released.promise;
    },
  };
  try {
    const abandoned = await hold();
    const claims = Object.fromEntries(
      ["first", "second"].map((name) => [
        name,
        acquire({ clock, io }).then((claim) => (settled.push(name), claim)),
      ]),
    );
    await waitFor(() => settled.length !== 0, "one waiter takes the lock");
    const winner = await claims[settled[0]!];
    assert.ok(winner?.kind === "compile");
    const token = fs.readFileSync(owner, "utf8");
    taken.resolve();
    await waitFor(
      () => looks >= 3 || settled.length === 2,
      "the other waiter looks again",
    );
    assert.equal(settled.length, 1, "the other waits for the holder");
    assert.equal(moves, 2);
    assert.equal(fs.readFileSync(owner, "utf8"), token, "the lock is back");

    winner.release();
    released.resolve();
    const loser = await claims[settled[0] === "first" ? "second" : "first"];
    assert.ok(loser?.kind === "compile", "it takes the released lock");
    assert.notEqual(fs.readFileSync(owner, "utf8"), token);
    loser.release();
    abandoned.release();
    assert.equal(fs.existsSync(lock), false);
  } finally {
    both.resolve();
    taken.resolve();
    released.resolve();
    await dispose();
  }
}
