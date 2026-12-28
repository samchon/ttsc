import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";
import { createWatchingClock } from "../../internal/shared-compile/createWatchingClock";

/**
 * Verifies a waiter whose move of an abandoned lock is refused looks once more,
 * and then takes the lock or compiles without one.
 *
 * Windows refuses the move while another waiter still reads the owner file. One
 * more look is enough for that, and a refusal that stays must not hold up the
 * build (samchon/ttsc#3388).
 *
 * 1. Leave the lock of a process that is gone, and refuse its move once.
 * 2. Refuse each move.
 * 3. Refuse one move, and let another holder come and go meanwhile.
 *
 * @evidence contracts/testing.md#behavioral-verification A real claim meets a real lock folder through a rename that fails as Windows does. Its looks and moves are counted.
 * @evidence contracts/testing.md#independent-expectations One refusal is worth one look and one more move. A new holder that leaves by itself is worth a second look and no move.
 * @evidence contracts/testing.md#distinguishing-cases Both codes of a busy file, and a move that is free again, refused again or no longer due.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The clock and the refused operation are supplied, so every system runs every row.
 */
export async function test_a_lock_that_cannot_be_moved_gets_one_more_look(): Promise<void> {
  const { acquire, dispose, lock, owner } = await createLockClaims();
  const dead = `${0x7fffffff}:gone`;
  const ledger = new TestFailureLedger();
  try {
    for (const code of ["EBUSY", "EPERM"])
      for (const then of ["free", "busy", "replaced"] as const)
        await ledger.rowAsync(`${code}, then ${then}`, async () => {
          fs.rmSync(lock, { force: true, recursive: true });
          fs.mkdirSync(lock);
          fs.writeFileSync(owner, dead);
          const replaced = then === "replaced";
          let moves = 0;
          let looks = 0;
          const claim = await acquire({
            clock: createWatchingClock(
              () => 0,
              (count) => {
                looks = count;
                if (replaced && count === 1)
                  fs.writeFileSync(owner, `${process.pid}:successor`);
                else if (replaced && count === 2)
                  fs.rmSync(lock, { recursive: true });
                else if (count > 1) throw new Error("one look too many");
              },
            ),
            io: {
              ...fs.promises,
              rename: async (from, to) => {
                if (from === lock && (++moves === 1 || then === "busy"))
                  throw Object.assign(new Error("busy"), { code });
                await fs.promises.rename(from, to);
              },
            },
          });
          const left = fs.existsSync(owner)
            ? fs.readFileSync(owner, "utf8")
            : undefined;
          if (claim?.kind === "compile") claim.release();
          assert.deepEqual(
            { claim: claim?.kind, looks, moves },
            {
              claim: then === "busy" ? undefined : "compile",
              looks: replaced ? 2 : 1,
              moves: replaced ? 1 : 2,
            },
          );
          if (then === "busy")
            assert.equal(left, dead, "the lock stays as it was");
        });
  } finally {
    await dispose();
  }
  ledger.throwIfFailed("locks that cannot be moved");
}
