import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies every way a run ends its wait for the producer of a build.
 *
 * Admission only saves work. A wait that never ends hangs the run, and one that
 * takes a live producer's lock lets two runs publish one request. The wait's
 * limit is ten minutes, so no case reached it (samchon/ttsc#2350).
 *
 * 1. Take a free request, ask for it again in the same process and release it
 *    twice around a successor.
 * 2. Wait for a producer that finishes, is replaced, ended or outlasts the limit,
 *    and read the answer and what lies in the lock afterwards.
 * 3. Refuse each lock coordinate, including after admission. Require renewal
 *    to end even when the generation must stay. Try a file in the lock's place.
 *
 * @evidence contracts/testing.md#behavioral-verification The production admission works on real lock directories; only the limit and what happens between two looks are supplied.
 * @evidence contracts/testing.md#independent-expectations The documented outcome of each ending is written out, and the generation left in the lock is the test's own.
 * @evidence contracts/testing.md#distinguishing-cases A finished, replaced, ended and lasting producer, both entries, and refusals before and after acquisition are separate.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder. It starts nothing and never sleeps.
 */
export function test_runtime_build_admission_declines_or_retries_but_never_steals(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-admission-"));
  let count = 0;
  const lock = (): string => path.join(root, `${count++}.lock`);
  const acquire = (lockDir: string) => {
    const lease = acquireDependencyBuildLock(lockDir);
    assert.ok(lease !== null, "the lock is free");
    return lease;
  };
  /** The generation holding a lock, or nothing. */
  const holder = (lockDir: string): string | undefined => {
    const observed = inspectDependencyBuildLock(lockDir, Date.now());
    return observed.state === "released"
      ? undefined
      : observed.fence.generation;
  };
  const waiters = (lockDir: string): string =>
    path.join(lockDir, "current", "waiters");
  const never = (): void => assert.fail("nothing is left to wait for");

  // 1. One process never waits for itself, and its late release is harmless.
  const own = lock();
  const held = RuntimeBuildAdmission.enter(own, undefined, { pause: never });
  assert.ok(held !== undefined && held !== "retry");
  assert.equal(held.waited(), false);
  assert.equal(
    RuntimeBuildAdmission.enter(own, undefined, { pause: never }),
    undefined,
  );
  assert.equal(RuntimeBuildAdmission.tryEnter(own), undefined);
  fs.mkdirSync(waiters(own));
  assert.equal(held.waited(), false, "an empty folder records nobody");
  fs.writeFileSync(path.join(waiters(own), "another-run"), "");
  assert.equal(held.waited(), true);
  held.release();
  assert.equal(holder(own), undefined);
  const successor = acquire(own);
  held.release();
  assert.equal(holder(own), successor.generation);

  // 2. What the producer does while a run waits for it.
  assert.equal(RuntimeBuildAdmission.tryEnter(own), undefined);
  assert.equal(fs.existsSync(waiters(own)), false, "that entry never waits");
  assert.equal(
    RuntimeBuildAdmission.enter(own, undefined, { budgetMs: 0, pause: never }),
    undefined,
    "a wait past its limit",
  );
  assert.equal(holder(own), successor.generation);
  assert.equal(fs.readdirSync(waiters(own)).length, 1);
  let looks = 0;
  let next: ReturnType<typeof acquire> | undefined;
  assert.equal(
    RuntimeBuildAdmission.enter(own, undefined, {
      pause: () => {
        if (++looks !== 2) return;
        releaseDependencyBuildLock(own, successor);
        next = acquire(own);
      },
    }),
    "retry",
    "another run took the request over",
  );
  assert.equal(looks, 2);
  assert.equal(holder(own), next!.generation);
  assert.equal(
    fs.existsSync(waiters(own)),
    false,
    "the next producer has no waiter",
  );
  assert.equal(
    RuntimeBuildAdmission.enter(own, undefined, {
      pause: () => releaseDependencyBuildLock(own, next!),
    }),
    "retry",
    "the producer finished",
  );
  const again = RuntimeBuildAdmission.tryEnter(own);
  assert.ok(again !== undefined);
  again.release();

  /** A lock whose producer ended without releasing it. */
  const orphaned = (): string => {
    const lockDir = lock();
    acquire(lockDir);
    const owner = path.join(lockDir, "current", "owner.json");
    fs.writeFileSync(
      owner,
      JSON.stringify({
        ...JSON.parse(fs.readFileSync(owner, "utf8")),
        pid: 2_147_483_646,
      }),
    );
    return lockDir;
  };
  const dead = orphaned();
  assert.equal(
    RuntimeBuildAdmission.enter(dead, undefined, { pause: never }),
    "retry",
  );
  assert.equal(fs.existsSync(path.join(dead, "current")), false);

  // 3. A store's boundary covers each coordinate before anything changes there.
  for (const refused of ["", "current", "retired"]) {
    const lockDir = lock();
    const canChange = (directory: string): boolean =>
      directory !== path.join(lockDir, refused);
    assert.equal(RuntimeBuildAdmission.enter(lockDir, canChange), undefined);
    assert.equal(RuntimeBuildAdmission.tryEnter(lockDir, canChange), undefined);
    assert.equal(fs.existsSync(lockDir), false, refused);
  }
  const busy = lock();
  const lease = acquire(busy);
  assert.equal(
    RuntimeBuildAdmission.enter(
      busy,
      (directory) => directory !== waiters(busy),
      { budgetMs: 0 },
    ),
    undefined,
  );
  assert.equal(fs.existsSync(waiters(busy)), false);
  releaseDependencyBuildLock(busy, lease);

  // The boundary may close while the run looks: then the dead lock stays.
  const closed = orphaned();
  let asked = 0;
  assert.equal(
    RuntimeBuildAdmission.enter(closed, () => ++asked <= 3, { pause: never }),
    undefined,
  );
  assert.equal(fs.existsSync(path.join(closed, "current")), true);

  const guarded = lock();
  let allowed = true;
  const guard = RuntimeBuildAdmission.tryEnter(guarded, () => allowed);
  assert.ok(guard);
  const generation = holder(guarded);
  assert.ok(generation);
  let stops = 0;
  LockHolder.sustain(guarded, generation, () => () => ++stops);
  allowed = false;
  guard.release();
  guard.release();
  try {
    assert.equal(stops, 1, "a refused runtime release must stop renewal");
    assert.equal(
      LockRecord.generation(path.join(guarded, "current")),
      generation,
    );
    assert.ok(fs.existsSync(path.join(guarded, `holder-${generation}`)));
  } finally {
    assert.equal(releaseDependencyBuildLock(guarded, { generation }), true);
  }

  const file = lock();
  fs.writeFileSync(file, "");
  assert.equal(RuntimeBuildAdmission.enter(file), undefined);
  assert.equal(RuntimeBuildAdmission.tryEnter(file), undefined);
}
