import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";

/**
 * Verifies one waiter of a killed holder compiles in its place while the other
 * adopts that result, and that only the part which the dead one wrote goes.
 *
 * A worker can be killed while it writes. Its lock and its half file name a
 * process that will never finish them, and a compile for each waiter would undo
 * the sharing.
 *
 * 1. Leave a killed holder's lock, its half file and that of a live writer.
 * 2. Let two waiters claim the state.
 * 3. Publish the result of the one that holds the lock.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real claims wait at a real lock, and the answers and the files that remain are compared.
 * @evidence contracts/testing.md#independent-expectations One compile serves both, so the answers are one of each kind, and the adopted one names the literal publisher.
 * @evidence contracts/testing.md#distinguishing-cases The waiter that compiles against the one that adopts, and the half file of a dead against that of a live writer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. No process runs or dies; an id above every system's limit stands for the killed one.
 */
export async function test_a_killed_compile_is_finished_once_for_every_waiter(): Promise<void> {
  const { acquire, dispose, hold, lock, manifest, store } =
    await createLockClaims();
  const dead = AuthoredStateLock.ABSENT_PID;
  try {
    await hold();
    AuthoredStateLock.rewrite(lock, { pid: dead });
    const partial = `${manifest}.${dead}.0.tmp`;
    const writing = `${manifest}.${process.pid}.0.tmp`;
    for (const file of [partial, writing]) fs.writeFileSync(file, "{");

    const waiters = [acquire({ adopt: true }), acquire({ adopt: true })];
    const next = await Promise.race(waiters);
    assert.ok(next?.kind === "compile", "nothing was published to adopt");
    await next.publish(store.publication({}, "/after-the-death"));
    next.release();
    const answers = await Promise.all(waiters);
    assert.deepEqual(answers.map((claim) => claim?.kind).sort(), [
      "adopt",
      "compile",
    ]);
    assert.deepEqual(
      answers.flatMap((claim) =>
        claim?.kind === "adopt" ? [claim.publication.scratchDirectory] : [],
      ),
      ["/after-the-death"],
    );
    assert.equal(fs.existsSync(lock), false);
    assert.equal(fs.existsSync(partial), false, "the part of the dead writer");
    assert.equal(fs.existsSync(writing), true, "the part of the live writer");
  } finally {
    await dispose();
  }
}
