import assert from "node:assert/strict";
import fs from "node:fs";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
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
 * 1. Leave a lock with an old date and one of nine owners.
 * 2. Claim it, and count the looks before it is taken or released.
 *
 * @evidence contracts/testing.md#behavioral-verification A real claim waits at a real lock folder, whose heartbeat and release the test writes between two looks.
 * @evidence contracts/testing.md#independent-expectations 15 seconds are 15 looks of a second or 30 of half a second, and one look counts for a second at most. A lock that is never taken is released at the 40th look.
 * @evidence contracts/testing.md#distinguishing-cases A process that is gone, that lives, that belongs to another table, and none, each silent or not, and an owner that renews its lock.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The steady clock is supplied, so no row waits.
 */
export async function test_a_lock_is_taken_over_only_after_a_watched_silence(): Promise<void> {
  const { acquire, dispose, lock, owner, store } = await createLockClaims();
  const foreign = ProcessOwner.format({
    hostname: "elsewhere",
    pid: 0x7fffffff,
    scope: "another table",
  });
  const elsewhere = `${foreign}:there`;
  const gone = `${0x7fffffff}:gone`;
  const here = `${process.pid}:here`;
  const ledger = new TestFailureLedger();
  try {
    for (const [label, token, step, beats, expected] of [
      ["a process that is gone", gone, 0, false, 0],
      ["a process that lives", here, 0, false, 40],
      ["a silent process that lives", here, 1_000, false, 15],
      ["another table, with an old date", elsewhere, 0, false, 40],
      ["another table, silent", elsewhere, 500, false, 30],
      ["another table, after a sleep", elsewhere, 3_600_000, false, 15],
      ["another table, renewed", elsewhere, 1_000, true, 40],
      ["no process yet", undefined, 0, false, 40],
      ["no process, silent", undefined, 1_000, false, 15],
    ] as const)
      await ledger.rowAsync(label, async () => {
        fs.rmSync(lock, { force: true, recursive: true });
        fs.mkdirSync(lock);
        if (token !== undefined) fs.writeFileSync(owner, token);
        const old = Date.now() - 48 * 3_600_000;
        fs.utimesSync(lock, new Date(old), new Date(old));
        let looks = 0;
        const claim = await acquire({
          clock: createWatchingClock(
            () => step,
            (count) => {
              looks = count;
              const beat = new Date(old + count * 2_000);
              if (count === 40) fs.rmSync(lock, { recursive: true });
              else if (beats) fs.utimesSync(lock, beat, beat);
            },
          ),
        });
        if (claim?.kind === "compile") claim.release();
        assert.equal(looks, expected, "looks before the lock is taken");
        assert.equal(claim?.kind, "compile");
        assert.deepEqual(
          fs
            .readdirSync(store.directory)
            .filter((entry) => entry.includes(".lock")),
          [],
          "nothing of the lock remains",
        );
      });
  } finally {
    await dispose();
  }
  ledger.throwIfFailed("locks that another process left");
}
