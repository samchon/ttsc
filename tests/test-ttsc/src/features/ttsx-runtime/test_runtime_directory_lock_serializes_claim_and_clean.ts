import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { withRuntimeDirectoryLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/withRuntimeDirectoryLock";
import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/system/process/HeldTerminationSignals";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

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
 * 3. Free the lock during its work, and replace a directory of a managed lock by a
 *    link. Each release warns, ends renewal and keeps the work's answer.
 * 4. Claim the directory, then clean it: only the clean starts the thread that
 *    renews the lock, since deleting a large tree may take longer than a waiter
 *    in another container waits for a sign of life.
 *
 * @evidence contracts/testing.md#behavioral-verification The production wrapper uses real lock files and a competing acquisition. The unit reads Node's listener list and counts renewal stops on refusal.
 * @evidence contracts/testing.md#independent-expectations Exclusion is asked of another acquisition at the authored moments, and Node's own list says what a signal would reach; ESRCH establishes the ended owner.
 * @evidence contracts/testing.md#distinguishing-cases A free lock, a held one, one freed by a failure and one left by an ended owner are the states a claim or clean meets.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary root, releases its listener and starts no process.
 */
export async function test_runtime_directory_lock_serializes_claim_and_clean(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-runtime-lock-"),
  );
  const runtime = path.join(root, "ttsx");
  const directory = `${runtime}.lock`;
  const lock = ttsxLock(directory);
  // An empty parent would make Windows ask a program how it compares names.
  fs.mkdirSync(runtime);

  // 1. The lock spans the work, however the work ends.
  assert.equal(
    withRuntimeDirectoryLock(runtime, () => lock.acquire()),
    "held",
  );
  const failure = new Error("authored work failure");
  assert.throws(
    () =>
      withRuntimeDirectoryLock(runtime, () => {
        throw failure;
      }),
    (error) => error === failure,
  );

  // 2. The lock is free again, and its next owner ends without a release.
  assert.throws(() => process.kill(AuthoredLock.ABSENT_PID, 0), {
    code: "ESRCH",
  });
  AuthoredLock.abandon(lock);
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

  // 3. A lock that was not released is reported, and the work's answer stays.
  const warnings: string[] = [];
  const warned = (warning: Error & { code?: string }): void => {
    if (warning.code === "TTSC_RUNTIME_DIRECTORY_LOCK_RELEASE")
      warnings.push(warning.message);
  };
  const held = (): string => {
    const generation = AuthoredLock.holder(lock);
    assert.ok(generation);
    return generation;
  };
  process.on("warning", warned);
  try {
    assert.equal(
      withRuntimeDirectoryLock(runtime, () => lock.reclaim(held())),
      "retired",
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /was not released/);

    // In managed storage the release must not follow a link that appeared.
    const project = path.join(root, "project");
    const outside = path.join(root, "outside");
    const retired = path.join(directory, "retired");
    fs.mkdirSync(project);
    fs.mkdirSync(outside);
    let stops = 0;
    const kept = withRuntimeDirectoryLock(runtime, () => {
      const generation = held();
      LockHolder.sustain(directory, generation, () => () => ++stops);
      fs.rmSync(retired, { force: true, recursive: true });
      fs.symlinkSync(outside, retired, "junction");
      return generation;
    }, [project]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(warnings.length, 2);
    assert.match(warnings[1]!, /unsafe system runtime lock/);
    try {
      assert.equal(stops, 1, "a refused directory release must stop renewal");
      assert.equal(
        LockRecord.generation(path.join(directory, "current")),
        kept,
      );
      assert.ok(fs.existsSync(path.join(directory, `holder-${kept}`)));
      assert.deepEqual(fs.readdirSync(outside), []);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(retired);
      else fs.unlinkSync(retired);
      assert.equal(lock.release({ generation: kept }), true);
    }
  } finally {
    process.off("warning", warned);
  }

  // 4. Node reports a thread one turn after its start.
  let threads = 0;
  const started = (): void => void ++threads;
  const cleaned = path.join(root, "cleaned");
  TestProject.writeFiles(cleaned, { "package.json": '{"private":true}' });
  process.on("worker", started);
  try {
    withRuntimeDirectoryLock(runtime, () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(threads, 0, "a claim is brief");
    cleanCompilerCaches({
      projectRoot: cleaned,
      cacheDir: undefined,
      env: { TTSC_CACHE_DIR: root },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(threads, 1, "a thread renews the lock while a tree goes");
  } finally {
    process.off("worker", started);
  }
}
