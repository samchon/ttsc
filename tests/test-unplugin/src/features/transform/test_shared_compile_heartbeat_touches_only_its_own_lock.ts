import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies the holder of a lock renews its date once per second, only while it
 * holds the lock, and stops when it loses or releases it.
 *
 * A waiter takes a lock whose date stands still for 15 seconds. A holder that
 * did not renew it would lose a long compile, and one that renewed the lock of
 * its successor would keep that lock alive after the successor died.
 *
 * 1. Claim the lock, beat once, and compare the date of the lock.
 * 2. Release the claim twice, and require one stop and no lock.
 * 3. Give the lock of a second claim to a successor. The beats of the former
 *    holder stop at once, and its release leaves the successor.
 *
 * @evidence contracts/testing.md#behavioral-verification claimSharedCompile holds a real lock, and its own beat writes the date.
 * @evidence contracts/testing.md#independent-expectations The old date is an authored literal, so any renewal changes it. The period has to be far below the 15 seconds after which a waiter takes the lock.
 * @evidence contracts/testing.md#distinguishing-cases A holder that releases its lock against one that loses it. A refused renewal is owned by test_directory_lock_ends_a_holder_by_the_silence_it_allows.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The beats are supplied, so no timer runs.
 */
export async function test_shared_compile_heartbeat_touches_only_its_own_lock(): Promise<void> {
  const store = createSharedCompileStore();
  const [identity, state] = ["a".repeat(32), "b".repeat(32)] as const;
  const lock = store.lock(identity, state);
  const old = new Date("2020-01-01T00:00:00Z");
  const hold = async () => {
    const beats: { beat: () => void; milliseconds: number }[] = [];
    let stops = 0;
    const claim = await store.refuse(identity, state, {
      repeat: (beat, milliseconds) => {
        beats.push({ beat, milliseconds });
        return () => void (stops += 1);
      },
    });
    assert.ok(claim?.kind === "compile");
    assert.deepEqual(
      beats.map(({ milliseconds }) => milliseconds),
      [1_000],
    );
    return { beat: beats[0]!.beat, claim, stops: () => stops };
  };

  const first = await hold();
  const sign = AuthoredStateLock.sign(lock);
  fs.utimesSync(sign, old, old);
  first.beat();
  assert.ok(fs.statSync(sign).mtimeMs > old.getTime(), "it is renewed");
  assert.equal(first.stops(), 0);
  first.claim.release();
  first.claim.release();
  assert.equal(first.stops(), 1);
  assert.deepEqual(store.locks(), []);

  const former = await hold();
  const successor = AuthoredStateLock.succeed(lock);
  assert.equal(former.stops(), 1);
  former.claim.release();
  assert.equal(former.stops(), 1);
  assert.equal(AuthoredStateLock.holder(lock), successor);
  AuthoredStateLock.free(lock);
  assert.deepEqual(store.locks(), []);
}
