import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/internal/HeldTerminationSignals";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the runtime directory lock excludes others while its work runs, and
 * that meeting a held lock waits instead of failing or entering.
 *
 * A claim and a clean of one runtime directory must not overlap. A run that
 * waits blocks its event loop, where a held termination listener could not run:
 * Ctrl-C was ignored for up to ten minutes.
 *
 * 1. Run work under the lock: nobody else acquires it meanwhile, and anybody can
 *    afterwards, also when the work failed.
 * 2. Leave the lock with an owner that ended, and hold a termination listener: the
 *    next work enters after one wait, with the listener set aside until the
 *    event loop turns.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production wrapper over real lock files, with the production acquisition as the contender, and reads Node's listener list.
 * @evidence contracts/testing.md#independent-expectations Exclusion is asked of another acquisition at the authored moments, and Node's own list says what a signal would reach; ESRCH establishes the ended owner.
 * @evidence contracts/testing.md#distinguishing-cases A free lock, a held one, one freed by a failure and one left by an ended owner are the states a claim or clean meets.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary root, releases its listener and starts no process.
 */
export async function test_runtime_directory_lock_serializes_claim_and_clean(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-runtime-lock-"),
  );
  const runtime = path.join(root, "ttsx");
  const lock = `${runtime}.lock`;
  // An empty parent would make Windows ask a program how it compares names.
  fs.mkdirSync(runtime);

  // 1. The lock spans the work, however the work ends.
  assert.equal(
    withRuntimeDirectoryLock(runtime, () => acquireDependencyBuildLock(lock)),
    null,
  );
  const failure = new Error("authored work failure");
  assert.throws(
    () =>
      withRuntimeDirectoryLock(runtime, () => {
        throw failure;
      }),
    (error) => error === failure,
  );
  const left = acquireDependencyBuildLock(lock);
  assert.ok(left !== null);

  // 2. The owner of that acquisition ends without a release.
  const absent = 2_147_483_646;
  assert.throws(() => process.kill(absent, 0), { code: "ESRCH" });
  const file = path.join(lock, "current", "owner.json");
  const owner = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...owner, pid: absent }));
  const listener = (): void => undefined;
  const listening = (): boolean =>
    process.listeners("SIGINT").includes(listener);
  const release = HeldTerminationSignals.hold("SIGINT", listener);
  try {
    assert.equal(listening(), true);
    assert.equal(withRuntimeDirectoryLock(runtime, listening), false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(listening(), true);
  } finally {
    release();
  }
}
