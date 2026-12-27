import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a failed retirement leaves the holder's evidence intact
 * (#3468).
 *
 * 1. Retire a generation, collect its tombstone and take the lock again.
 * 2. Hide the new id. Neither a late release nor a recovery can move the
 *    successor. Only its own release ends its renewal.
 * 3. Block the destination of a known generation. Check its file, the stop count
 *    and a later successful retirement once the obstruction is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification Real leases meet a missing generation file and an occupied tombstone. The supplied renewal reports when the owner ends it.
 * @evidence contracts/testing.md#independent-expectations The test holds the current lease. A former holder has no claim on it. An unsuccessful rename must leave both generation and evidence in place.
 * @evidence contracts/testing.md#distinguishing-cases Missing, unreadable and matching generations separate a spent lease, uncertain ownership and a blocked destination. Recovery cannot stop an active local holder.
 * @evidence contracts/testing.md#execution-ownership The unit owns a temporary lock, starts no worker and repairs each obstruction itself.
 */
export function test_dependency_lock_release_preserves_unconfirmed_generations(): void {
  const lock = path.join(TestProject.tmpdir("ttsx-fence-"), "entry.lock");
  const current = path.join(lock, "current");
  const marker = path.join(current, "generation");
  const spent = acquireDependencyBuildLock(lock);
  assert.ok(spent);
  assert.equal(releaseDependencyBuildLock(lock, spent), true);
  assert.equal(
    fs.existsSync(path.join(lock, "retired", spent.generation)),
    false,
  );
  assert.equal(releaseDependencyBuildLock(lock, spent), false);

  const held = acquireDependencyBuildLock(lock);
  assert.ok(held);
  let stops = 0;
  LockHolder.sustain(lock, held.generation, () => () => ++stops);
  const hidden = path.join(lock, "hidden");
  fs.renameSync(marker, hidden);
  try {
    assert.throws(
      () => releaseDependencyBuildLock(lock, spent),
      /has no valid generation/,
      "cannot retire an unreadable successor",
    );
    assert.throws(
      () => reclaimDependencyBuildLock(lock, held),
      /has no valid generation/,
    );
    assert.equal(stops, 0);
    assert.throws(
      () => releaseDependencyBuildLock(lock, held),
      /has no valid generation/,
    );
    assert.equal(stops, 1);
    assert.ok(fs.existsSync(path.join(lock, `holder-${held.generation}`)));
  } finally {
    if (fs.existsSync(current)) {
      fs.renameSync(hidden, marker);
      assert.equal(releaseDependencyBuildLock(lock, held), true);
    } else LockHolder.stop(held.generation);
  }
  assert.equal(stops, 1);

  const blocked = acquireDependencyBuildLock(lock);
  assert.ok(blocked);
  LockHolder.sustain(lock, blocked.generation, () => () => ++stops);
  const occupied = path.join(lock, "retired", blocked.generation);
  const sign = path.join(lock, `holder-${blocked.generation}`);
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "occupied"), "other");
  try {
    assert.equal(reclaimDependencyBuildLock(lock, blocked), false);
    assert.equal(stops, 1);
    assert.equal(releaseDependencyBuildLock(lock, blocked), false);
    assert.equal(stops, 2);
    assert.ok(fs.existsSync(sign));
    assert.equal(LockRecord.generation(current), blocked.generation);
  } finally {
    fs.renameSync(occupied, path.join(lock, "aside"));
    assert.equal(releaseDependencyBuildLock(lock, blocked), true);
  }
  assert.equal(fs.existsSync(sign), false);
  assert.equal(stops, 2);
}
