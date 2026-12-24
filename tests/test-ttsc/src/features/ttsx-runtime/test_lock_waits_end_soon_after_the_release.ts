import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { createLockPause } from "../../../../../packages/ttsc/src/internal/createLockPause";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a waiter of a directory lock sleeps on after the release for no
 * longer than the lock was held, and asks a long holder rarely.
 *
 * Every ttsx run takes the lock of its cache directory for a few milliseconds.
 * With a constant pause, the second of two runs slept 50 milliseconds for a
 * lock nobody held any more (samchon/ttsc#2423).
 *
 * 1. Hold a lock for 5 milliseconds of a clock the test owns, and wait for it in
 *    each of the three waits: the pauses are 1, 2 and 4 milliseconds.
 * 2. Let the pauses run on for a second, and cut one to a remaining budget.
 *
 * @evidence contracts/testing.md#behavioral-verification The production waits meet a real held lock, and the test's sleep releases it when its clock reaches the authored time.
 * @evidence contracts/testing.md#independent-expectations Pauses that double from one millisecond pass 5 at 7; a second needs 63 milliseconds of growing pauses and 19 of 50, which is 25 looks.
 * @evidence contracts/testing.md#distinguishing-cases A brief and a long hold separate the growing pause from a constant one in either direction, and a short budget separates the cut.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary root and its clock; it starts no process and never sleeps.
 */
export function test_lock_waits_end_soon_after_the_release(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-lock-wait-"));
  const runtime = path.join(root, "ttsx");
  // An empty parent would make Windows ask a program how it compares names.
  fs.mkdirSync(runtime);

  const waits: [string, (lock: string, sleep: Sleep) => unknown, unknown][] = [
    [
      `${runtime}.lock`,
      (_lock, sleep) =>
        withRuntimeDirectoryLock(runtime, () => "entered", undefined, sleep),
      "entered",
    ],
    [
      path.join(root, "build.lock"),
      (lock, pause) => RuntimeBuildAdmission.enter(lock, undefined, { pause }),
      "retry",
    ],
    [
      path.join(root, "dependency.lock"),
      (lock, sleep) =>
        DependencyBuildAdmission.wait(
          path.join(root, "dependency"),
          path.join(root, "dependency.json"),
          lock,
          60_000,
          undefined,
          sleep,
        ).outcome,
      "released",
    ],
  ];
  for (const [lock, wait, expected] of waits) {
    const lease = acquireDependencyBuildLock(lock);
    assert.ok(lease !== null);
    const pauses: number[] = [];
    let clock = 0;
    const answer = wait(lock, (milliseconds) => {
      pauses.push(milliseconds);
      const before = clock;
      clock += milliseconds;
      if (before < 5 && clock >= 5) releaseDependencyBuildLock(lock, lease);
      assert.ok(clock < 1_000, `${lock} was released and is still waited for`);
    });
    assert.equal(answer, expected, lock);
    assert.deepEqual(pauses, [1, 2, 4], lock);
  }

  let clock = 0;
  let looks = 0;
  const pause = createLockPause((milliseconds) => {
    clock += milliseconds;
    ++looks;
  });
  while (clock < 1_000) pause();
  assert.equal(looks, 25);
  const before = clock;
  pause(3);
  assert.equal(clock - before, 3);
}

type Sleep = (milliseconds: number) => void;
