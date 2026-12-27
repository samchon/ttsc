import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that one waiter recovers the lock of an ended owner, and that no
 * late step of a former holder touches its successor.
 *
 * Every step names the generation it acts on, so the order in which contenders
 * act decides the outcome, not the process they run in. This case performs the
 * adverse order itself.
 *
 * 1. Show a dead owner of another generation, then the same owner of the held
 *    generation. Only the second allows recovery. Let A recover and take the
 *    lock before B acts. B's recovery and acquisition both fail.
 * 2. Retire A's generation, let B take the lock, and let A release late, with its
 *    tombstone and after that was given up: B still holds it, and B's own
 *    release succeeds.
 * 3. Require every spent step to fail on the free lock, with the first
 *    generation's tombstone kept for its live observer and B's collected.
 * 4. Remove the owner record of a held generation: it is held for 30 seconds and
 *    recoverable then. Keep a lock whose directory cannot be read.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production acquire, inspect, reclaim and release over one real lock directory and reads their answers and the tombstones.
 * @evidence contracts/testing.md#independent-expectations The authored order fixes the only holder at each moment, and ESRCH establishes that the first owner ended.
 * @evidence contracts/testing.md#distinguishing-cases A mismatched or absent generation cannot authorize recovery by pid. A stale recovery, a stale acquisition, a late release and a late recovery each meet a live successor or a free lock.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary lock directory and starts no process.
 */
export function test_dependency_lock_corpus_preserves_dead_owner_and_successor_fencing(): void {
  const lock = path.join(
    TestProject.tmpdir("ttsc-dependency-lock-corpus-"),
    "entry.lock",
  );
  const holder = (): string | undefined => {
    const observed = inspectDependencyBuildLock(lock, Date.now());
    return observed.state === "active" ? observed.fence.generation : undefined;
  };
  const retired = (generation: string): boolean =>
    fs.existsSync(path.join(lock, "retired", generation));

  // 1. Both contenders observe the ended owner before either acts.
  const seed = acquireDependencyBuildLock(lock);
  assert.ok(seed !== null);
  const absent = 2_147_483_646;
  assert.throws(() => process.kill(absent, 0), { code: "ESRCH" });
  const file = path.join(lock, "current", "owner.json");
  const owner = JSON.parse(fs.readFileSync(file, "utf8"));
  const other = seed.generation === "0".repeat(32) ? "1" : "0";
  for (const generation of [other.repeat(32), undefined]) {
    fs.writeFileSync(
      file,
      JSON.stringify({ ...owner, generation, pid: absent }),
    );
    assert.equal(
      holder(),
      seed.generation,
      "a predecessor cannot authorize recovery",
    );
    assert.equal(fs.existsSync(path.join(lock, "current", "observers")), false);
  }
  fs.writeFileSync(file, JSON.stringify({ ...owner, pid: absent }));
  const [a, b] = [1, 2].map(() => {
    const observed = inspectDependencyBuildLock(lock, Date.now());
    assert.ok(observed.state === "abandoned", observed.state);
    assert.deepEqual(observed.fence, seed);
    return observed.fence;
  });

  // Only the first recovery succeeds.
  assert.equal(reclaimDependencyBuildLock(lock, a!), true);
  const first = acquireDependencyBuildLock(lock);
  assert.ok(first !== null);
  assert.equal(reclaimDependencyBuildLock(lock, b!), false);
  assert.equal(acquireDependencyBuildLock(lock), null);
  assert.equal(holder(), first.generation);

  // 2. A's late release meets B's lock.
  assert.equal(reclaimDependencyBuildLock(lock, first), true);
  const successor = acquireDependencyBuildLock(lock);
  assert.ok(successor !== null);
  assert.equal(releaseDependencyBuildLock(lock, first), false);
  assert.equal(holder(), successor.generation);
  // A holder of another process table is given up after a month, with its
  // tombstone; it may only have stood still.
  fs.rmSync(path.join(lock, "retired", first.generation), {
    force: true,
    recursive: true,
  });
  assert.equal(releaseDependencyBuildLock(lock, first), false);
  assert.equal(holder(), successor.generation);
  assert.equal(releaseDependencyBuildLock(lock, successor), true);

  // 3. Nothing is left to act on.
  assert.deepEqual(inspectDependencyBuildLock(lock, Date.now()), {
    state: "released",
  });
  assert.equal(reclaimDependencyBuildLock(lock, seed), false);
  assert.equal(releaseDependencyBuildLock(lock, first), false);
  assert.equal(retired(seed.generation), true);
  assert.equal(retired(successor.generation), false);

  // 4. A generation without its owner record is given up once it is old.
  const unnamed = acquireDependencyBuildLock(lock);
  assert.ok(unnamed !== null);
  fs.rmSync(file);
  assert.equal(holder(), unnamed.generation);
  const late = inspectDependencyBuildLock(lock, Date.now() + 31_000);
  assert.ok(late.state === "abandoned", late.state);
  assert.equal(reclaimDependencyBuildLock(lock, late.fence), true);
  // Root reads every directory, and Windows has no such permission.
  if (process.getuid !== undefined && process.getuid() !== 0) {
    fs.chmodSync(lock, 0o000);
    try {
      assert.equal(
        inspectDependencyBuildLock(lock, Date.now()).state,
        "active",
        "an unreadable lock may be held",
      );
    } finally {
      fs.chmodSync(lock, 0o700);
    }
  }
}
