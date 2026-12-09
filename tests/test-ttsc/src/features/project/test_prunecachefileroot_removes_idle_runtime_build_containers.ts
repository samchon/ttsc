import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { pruneCacheFileRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneCacheFileRoot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the admission lock of a runtime build identity, and a parked-build
 * container, leave the store once idle for the entry age and holding nothing.
 *
 * Every build identity of a store takes an `<identity>.lock` directory for its
 * admission (RuntimeBuildAdmission). An identity never requested again would
 * otherwise keep that directory forever.
 *
 * 1. Release a lock and age it 40 days; age a held lock and a lock that keeps a
 *    tombstone; keep a recently used lock; age an empty parked container and
 *    one that still holds a recent parked build.
 * 2. Collect with force.
 * 3. Assert only the idle empty lock is gone, and the held lock still releases.
 *
 * @evidence contracts/testing.md#behavioral-verification Real acquire and release produce the lock directories; pruneCacheFileRoot runs over the real tree and the directories are observed afterwards.
 * @evidence contracts/testing.md#independent-expectations The 30-day policy and the held or kept contents decide each verdict independently of the collector.
 * @evidence contracts/testing.md#distinguishing-cases An idle empty lock, an idle held lock, an idle lock with a kept tombstone and a recent empty lock separate age from contents.
 * @evidence contracts/testing.md#execution-ownership A unit test calling the lock owners and pruneCacheFileRoot directly on a TestProject tree whose times are set with utimes.
 */
export const test_prunecachefileroot_removes_idle_runtime_build_containers =
  (): void => {
    const root = path.join(
      TestProject.tmpdir("ttsc-cache-locks-"),
      "runtime-builds",
    );
    fs.mkdirSync(root, { recursive: true });
    const now = Date.now();
    const old = new Date(now - 40 * 24 * 60 * 60 * 1000);
    const age = (directory: string): void => fs.utimesSync(directory, old, old);
    const released = (name: string): string => {
      const lock = path.join(root, `${name}.lock`);
      const lease = acquireDependencyBuildLock(lock);
      assert.ok(lease);
      assert.equal(releaseDependencyBuildLock(lock, lease), true);
      return lock;
    };

    const idle = released("idle");
    age(idle);
    const recent = released("recent");
    const held = path.join(root, "held.lock");
    const lease = acquireDependencyBuildLock(held);
    assert.ok(lease);
    age(held);
    const kept = released("kept");
    fs.mkdirSync(path.join(kept, "retired", "f".repeat(32)));
    age(kept);

    const emptied = path.join(root, `${"e".repeat(64)}.pending`);
    fs.mkdirSync(emptied);
    age(emptied);
    const parking = path.join(root, `${"d".repeat(64)}.pending`);
    const parked = path.join(parking, "1-1-build");
    fs.mkdirSync(parked, { recursive: true });
    fs.writeFileSync(path.join(parked, "job.json"), "{}");
    age(parking);

    pruneCacheFileRoot(root, { force: true, now });
    assert.equal(fs.existsSync(emptied), false, "an emptied container leaves");
    assert.equal(fs.existsSync(parked), true, "a parked build stays");
    assert.equal(fs.existsSync(idle), false, "an idle empty lock leaves");
    assert.equal(fs.existsSync(recent), true, "a recent lock stays");
    assert.equal(fs.existsSync(path.join(held, "current")), true);
    assert.equal(
      fs.existsSync(path.join(kept, "retired", "f".repeat(32))),
      true,
      "a kept tombstone stays",
    );
    assert.equal(
      releaseDependencyBuildLock(held, lease),
      true,
      "a held lock whose retired directory was collected still releases",
    );
  };
