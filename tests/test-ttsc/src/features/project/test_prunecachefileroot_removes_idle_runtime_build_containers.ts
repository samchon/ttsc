import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { pruneCacheFileRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneCacheFileRoot";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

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
 *    absent, although a recent candidate stands in it.
 * 2. Leave two locks beside the others as a removal that was killed after its
 *    rename does, one of them 40 days ago.
 * 3. Collect with force once. Assert that the idle lock, the absent holder's lock
 *    and the old leftover are gone, that the others stay, and that the held
 *    lock still releases.
 *
 * @evidence contracts/testing.md#behavioral-verification Real acquire and release produce the lock directories; pruneCacheFileRoot runs over the real tree and the directories are observed afterwards.
 * @evidence contracts/testing.md#independent-expectations The 30-day policy, the held or kept contents and a pid that signal zero reports absent decide each verdict independently of the collector.
 * @evidence contracts/testing.md#distinguishing-cases An idle empty lock, an idle held lock, an idle lock with a kept tombstone and a recent empty lock separate age from contents; an absent holder stands beside the live one, and a leftover on either side of the age.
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
      const directory = path.join(root, `${name}.lock`);
      const lock = ttsxLock(directory);
      assert.equal(lock.release(AuthoredLock.acquire(lock)), true);
      assert.deepEqual(
        fs.readdirSync(directory),
        ["retired"],
        "nothing else stays",
      );
      return directory;
    };
    assert.throws(() => process.kill(AuthoredLock.ABSENT_PID, 0), {
      code: "ESRCH",
    });

    const idle = released("idle");
    age(idle);
    const recent = released("recent");
    const held = path.join(root, "held.lock");
    const lease = AuthoredLock.acquire(ttsxLock(held));
    const signs = path.join(held, `holder-${lease.generation}`);
    age(signs);
    age(held);
    const kept = released("kept");
    fs.mkdirSync(path.join(kept, "retired", "f".repeat(32)));
    age(kept);
    // One process was killed while it held this lock, another while it took it.
    // A contender that loses its candidate asks again.
    const killed = path.join(root, "killed.lock");
    AuthoredLock.abandon(ttsxLock(killed));
    fs.mkdirSync(path.join(killed, `candidate-${"a".repeat(32)}`));
    age(killed);
    const [outlived, moving] = ["b", "c"].map((digit) => {
      const aside = path.join(
        root,
        `gone.lock.candidate-${digit.repeat(32)}`,
        "retired",
      );
      fs.mkdirSync(aside, { recursive: true });
      return path.dirname(aside);
    }) as [string, string];
    age(outlived);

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
      ttsxLock(held).release(lease),
      true,
      "the collection took nothing from a held lock",
    );
    assert.equal(
      fs.existsSync(killed),
      false,
      "the killed holder's lock leaves",
    );
    assert.equal(fs.existsSync(outlived), false, "an old leftover leaves");
    assert.equal(fs.existsSync(moving), true, "a removal may still be at work");
  };
