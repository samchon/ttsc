import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { collectSystemRuntimeCaches } from "../../../../../packages/ttsc/src/launcher/internal/runtime/collectSystemRuntimeCaches";
import { pinSystemRuntimeCachePath } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeCachePath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a system runtime cache that nobody used for a month leaves.
 *
 * A cache prunes its own parts when its project runs, but a project that was
 * deleted or moved never runs again, so its cache stayed for good
 * (samchon/ttsc#2862). Every run renews the lock of its cache, so the age of
 * that lock tells the last use. The pass must not cost every run, so it goes
 * once a day.
 *
 * 1. Put caches with an old lock beside one that was locked recently, one whose
 *    run lives, one whose run is a project, one that is a project itself, and a
 *    link. Leave locks without a cache and what a killed pass left as well.
 * 2. Collect. Only the idle cache goes, by one rename into the trash of the own
 *    cache, and so do the idle lock without a cache and the leftover.
 * 3. Let the recently locked cache grow old. Half a day later it stays, and a day
 *    later it goes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pass runs over real caches, owner records and lock directories, and the names left in the shared directory and in the trash show what it did.
 * @evidence contracts/testing.md#independent-expectations The unit authors every age, owner and marker, so the names that must stay follow from them. A native ESRCH query independently establishes that the authored owner is dead.
 * @evidence contracts/testing.md#distinguishing-cases The caches differ from the idle one in one fact each: the age of the lock, the owner, a marker in the run, a marker in the cache, or a link in its place. A pass before the day is over differs from the next one in its time alone.
 * @evidence contracts/testing.md#execution-ownership The unit uses an owned temp root, passes each time to the pass instead of waiting and starts no installed product.
 */
export function test_a_system_runtime_cache_that_nobody_used_for_a_month_leaves(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-idle-caches-")),
  );
  const source = path.join(root, "src");
  const temporary = path.join(root, "system-temp");
  const ledger = new TestFailureLedger();
  try {
    fs.mkdirSync(source);
    fs.mkdirSync(temporary);
    const absentPid = 0x7fffffff;
    assert.throws(() => process.kill(absentPid, 0), { code: "ESRCH" });

    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const own = pinSystemRuntimeCachePath(source, temporary, [source]);
    assert.ok(own);
    const caches = path.dirname(own);
    const key = (digit: string): string => digit.repeat(16);
    const age = (name: string): void => {
      const old = new Date(now - 31 * day);
      fs.utimesSync(path.join(caches, name), old, old);
    };
    for (const digit of ["a", "b", "c", "d"]) {
      const run = path.join(caches, key(digit), "project", "run");
      fs.mkdirSync(run, { recursive: true });
      const owner = digit === "c" ? process.ppid : absentPid;
      ProcessOwnedDirectory.admit(run, owner);
      if (digit === "d") fs.writeFileSync(path.join(run, "go.work"), "go 1.24");
    }
    // One is a project itself, and a link stands where another one was.
    fs.mkdirSync(path.join(caches, key("1")));
    fs.writeFileSync(path.join(caches, key("1"), "go.work"), "go 1.24");
    fs.symlinkSync(source, path.join(caches, key("2")), "junction");
    for (const digit of ["1", "2", "a", "b", "c", "d", "e", "f"])
      fs.mkdirSync(path.join(caches, `${key(digit)}.lock`));
    fs.mkdirSync(path.join(caches, "unrelated"));
    age("unrelated");
    // A pass that was killed while it wrote its marker.
    fs.writeFileSync(path.join(caches, "..gc-last-run.1-0.tmp"), "1");
    age("..gc-last-run.1-0.tmp");
    for (const digit of ["1", "2", "a", "c", "d", "e"])
      age(`${key(digit)}.lock`);

    const left = (): string[] =>
      fs
        .readdirSync(caches)
        .filter((name) => !name.startsWith(path.basename(own)))
        .sort();
    // The retired cache keeps its lock, which was just taken, and one that
    // something else replaced keeps an idle one.
    const keptAfter = (...digits: string[]): string[] =>
      [
        ".gc-last-run",
        "unrelated",
        ...["1", "2", ...digits].map(key),
        ...["1", "2", "a", "b", "c", "d", "f"].map(
          (digit) => `${key(digit)}.lock`,
        ),
      ].sort();

    ledger.row("the first pass", () => {
      collectSystemRuntimeCaches(own, [source], now);
      // Recently locked, in use, and holding a project.
      assert.deepEqual(left(), keptAfter("b", "c", "d"));
    });
    ledger.row("the idle cache lies in the trash", () => {
      const trash = path.join(own, RuntimeTrash.DIRNAME);
      const [moved] = fs.readdirSync(trash);
      assert.deepEqual(fs.readdirSync(path.join(trash, moved!)), ["project"]);
    });
    age(`${key("b")}.lock`);
    ledger.row("one pass a day", () => {
      collectSystemRuntimeCaches(own, [source], now + day / 2);
      assert.deepEqual(left(), keptAfter("b", "c", "d"));
    });
    ledger.row("the pass of the next day", () => {
      collectSystemRuntimeCaches(own, [source], now + day);
      assert.deepEqual(left(), keptAfter("c", "d"));
    });
  } catch (error) {
    ledger.add(error);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
  ledger.throwIfFailed("the daily pass kept or took the wrong cache");
}
