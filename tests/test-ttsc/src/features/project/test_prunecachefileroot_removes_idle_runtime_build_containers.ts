import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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
 * otherwise keep that directory forever, also when its last holder was killed
 * (samchon/ttsc#2245).
 *
 * 1. Release a lock and age it 40 days; age a held lock and a lock that keeps a
 *    tombstone; keep a recently used lock; age an empty parked container and
 *    one that still holds a recent parked build. Age a lock whose holder is
 *    absent, with an old and a recent unpublished candidate.
 * 2. Collect with force.
 * 3. Assert only the idle empty lock is gone, and the held lock still releases.
 * 4. Assert the absent holder's generation is retired and its old candidate gone,
 *    and that the lock leaves once the collector counts as ended too.
 *
 * @evidence contracts/testing.md#behavioral-verification Real acquire and release produce the lock directories; pruneCacheFileRoot runs over the real tree and the directories are observed afterwards.
 * @evidence contracts/testing.md#independent-expectations The 30-day policy, the held or kept contents and a pid that signal zero reports absent decide each verdict independently of the collector.
 * @evidence contracts/testing.md#distinguishing-cases An idle empty lock, an idle held lock, an idle lock with a kept tombstone and a recent empty lock separate age from contents; an absent holder and candidates on both sides of the age separate leftovers from work in progress.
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
      assert.deepEqual(fs.readdirSync(lock), ["retired"], "nothing else stays");
      return lock;
    };
    const absent = 2_147_483_646;
    assert.throws(() => process.kill(absent, 0), { code: "ESRCH" });
    const recordAbsent = (directory: string, generation?: string): void =>
      fs.writeFileSync(
        path.join(directory, "owner.json"),
        JSON.stringify({ hostname: os.hostname(), pid: absent, generation }),
      );

    const idle = released("idle");
    age(idle);
    const recent = released("recent");
    const held = path.join(root, "held.lock");
    const lease = acquireDependencyBuildLock(held);
    assert.ok(lease);
    const signs = path.join(held, `holder-${lease.generation}`);
    age(signs);
    age(held);
    const kept = released("kept");
    fs.mkdirSync(path.join(kept, "retired", "f".repeat(32)));
    age(kept);
    // One process was killed while it held this lock, two while they took it.
    const killed = path.join(root, "killed.lock");
    const lost = acquireDependencyBuildLock(killed);
    assert.ok(lost);
    recordAbsent(path.join(killed, "current"), lost.generation);
    const candidates = ["a", "b"].map((digit) =>
      path.join(killed, `candidate-${digit.repeat(32)}`),
    );
    for (const candidate of candidates) fs.mkdirSync(candidate);
    age(candidates[0]!);
    age(killed);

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
      fs.existsSync(signs),
      true,
      "a holder keeps its signs of life",
    );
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

    // The collector itself observed the killed holder, so that tombstone stays
    // until the collector ended too. A recent candidate may still be taken.
    const tombstone = path.join(killed, "retired", lost.generation);
    assert.deepEqual(fs.readdirSync(killed).sort(), [
      path.basename(candidates[1]!),
      "retired",
    ]);
    const [observer] = fs.readdirSync(path.join(tombstone, "observers"));
    recordAbsent(path.join(tombstone, "observers", observer!));
    fs.rmdirSync(candidates[1]!);
    age(killed);
    pruneCacheFileRoot(root, { force: true, now });
    assert.equal(
      fs.existsSync(killed),
      false,
      "the killed holder's lock leaves",
    );
  };
