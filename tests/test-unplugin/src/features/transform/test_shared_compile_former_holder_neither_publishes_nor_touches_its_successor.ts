import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";
import { createWatchingClock } from "../../internal/shared-compile/createWatchingClock";

/**
 * Verifies a holder that lost its lock neither publishes over its successor nor
 * releases the successor's lock.
 *
 * A silent holder may still be alive and finish a slow compile. Its answer is
 * the older one, and a lock that it removed would let a third worker in
 * (samchon/ttsc#1515).
 *
 * 1. Take a lock, stay silent, and let another claim take it over.
 * 2. Publish the successor's result, then the former holder's.
 * 3. Release the former holder, then the successor.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real claims share one lock, and the publication and the held generation on the disk are compared.
 * @evidence contracts/testing.md#independent-expectations Each publication names its publisher by a literal, and the held generation is compared with the one that the successor took.
 * @evidence contracts/testing.md#distinguishing-cases A former holder that publishes and releases against a successor that does the same.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The waiter's clock is supplied; how long a silence must be is owned by test_a_lock_is_taken_over_only_after_a_watched_silence.
 */
export async function test_shared_compile_former_holder_neither_publishes_nor_touches_its_successor(): Promise<void> {
  const { dispose, hold, lock, manifest, store } = await createLockClaims();
  try {
    const former = await hold();
    const lost = AuthoredStateLock.holder(lock);
    const successor = await hold({ clock: createWatchingClock(() => 1_000) });
    const taken = AuthoredStateLock.holder(lock);
    assert.ok(taken !== undefined);
    assert.notEqual(taken, lost, "a silent lock is taken over");

    await successor.publish(store.publication({}, "/successor"));
    await former.publish(store.publication({}, "/former"));
    former.release();
    assert.equal(
      JSON.parse(fs.readFileSync(manifest, "utf8")).scratchDirectory,
      "/successor",
    );
    assert.equal(AuthoredStateLock.holder(lock), taken);

    successor.release();
    assert.equal(fs.existsSync(lock), false);
  } finally {
    await dispose();
  }
}
