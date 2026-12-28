import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";
import { createWatchingClock } from "../../internal/shared-compile/createWatchingClock";

/**
 * Verifies the lock of a process that is gone is taken at once, and any other
 * only after 15 seconds of silence that the waiter watched itself.
 *
 * The clocks of two hosts differ, and a computer sleeps. A date that is old by
 * the waiter's clock or a gap in its own watch proves no silence of the holder
 * (samchon/ttsc#2521).
 *
 * 1. Hold the lock in the name of one of seven owners, with an old date.
 * 2. Claim it, and count the looks before it is taken or released.
 *
 * @evidence contracts/testing.md#behavioral-verification A real claim waits at the real lock of another claim, whose heartbeat and release the test writes between two looks.
 * @evidence contracts/testing.md#independent-expectations 15 seconds are 15 looks of a second or 30 of half a second, and one look counts for a second at most. A lock that is never taken is released at the 40th look.
 * @evidence contracts/testing.md#distinguishing-cases A process that is gone, that lives and that belongs to another table, each silent or not, and an owner that renews its lock.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The steady clock is supplied, so no row waits. What the lock does without a readable owner is owned by test_directory_lock_ends_a_holder_by_the_silence_it_allows.
 */
export async function test_a_lock_is_taken_over_only_after_a_watched_silence(): Promise<void> {
  const { acquire, dispose, hold, lock, store } = await createLockClaims();
  const elsewhere = { hostname: "elsewhere", scope: "another table" };
  const gone = { pid: AuthoredStateLock.ABSENT_PID };
  const ledger = new TestFailureLedger();
  try {
    for (const [label, owner, step, beats, expected] of [
      ["a process that is gone", gone, 0, false, 0],
      ["a process that lives", {}, 0, false, 40],
      ["a silent process that lives", {}, 1_000, false, 15],
      ["another table, with an old date", elsewhere, 0, false, 40],
      ["another table, silent", elsewhere, 500, false, 30],
      ["another table, after a sleep", elsewhere, 3_600_000, false, 15],
      ["another table, renewed", elsewhere, 1_000, true, 40],
    ] as const)
      await ledger.rowAsync(label, async () => {
        const holder = await hold();
        AuthoredStateLock.rewrite(lock, owner);
        const sign = AuthoredStateLock.sign(lock);
        const old = Date.now() - 48 * 3_600_000;
        fs.utimesSync(sign, new Date(old), new Date(old));
        let looks = 0;
        const claim = await acquire({
          clock: createWatchingClock(
            () => step,
            (count) => {
              looks = count;
              const beat = new Date(old + count * 2_000);
              if (count === 40) holder.release();
              else if (beats) fs.utimesSync(sign, beat, beat);
            },
          ),
        });
        if (claim?.kind === "compile") claim.release();
        holder.release();
        assert.equal(looks, expected, "looks before the lock is taken");
        assert.equal(claim?.kind, "compile");
        assert.deepEqual(store.locks(), [], "nothing of the lock remains");
      });
  } finally {
    await dispose();
  }
  ledger.throwIfFailed("locks that another process left");
}
