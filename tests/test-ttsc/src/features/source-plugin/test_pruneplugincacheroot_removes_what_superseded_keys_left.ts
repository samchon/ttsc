import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { PluginBuildLockLease } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockLease";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies nothing of a superseded plugin key stays in the cache for good.
 *
 * Every plugin source change makes a new key. The binary of the old one was
 * evicted, but its coordination directory stayed, one for each key a project
 * ever had, and so did the unfinished files of killed writers.
 *
 * 1. Leave coordination directories whose holders ended: one goes when its binary
 *    is gone. It stays while the binary exists, a retired holder lives, a
 *    native build protects it, or somebody holds the lock, who keeps it. A
 *    link in its place is not followed.
 * 2. Acquire the removed key again: it starts anew. An acquisition whose directory
 *    is removed under it gets nothing and leaves nothing.
 * 3. Let a build finish right before the collector takes a key, and let another
 *    one hold the key the collector has lost since: both directories stay.
 * 4. Leave unfinished files 29 and 31 days old in the cache, in an entry in use
 *    and in the Go cache: only the older ones go, and neither a published file
 *    nor a directory of that name does. Removing one does not renew an unused
 *    entry.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped lock operations write the directories and the shipped collectors run over them; the surviving paths are compared.
 * @evidence contracts/testing.md#independent-expectations A pid the case itself finds absent is the ended holder, and authored ages around a month decide the files.
 * @evidence contracts/testing.md#distinguishing-cases Each kept directory differs from the removed one in one fact, and each kept file in its age, name or kind.
 * @evidence contracts/testing.md#execution-ownership The case owns its cache directories, ends the lease it takes and starts no process.
 */
export function test_pruneplugincacheroot_removes_what_superseded_keys_left(): void {
  assert.throws(() => process.kill(ABSENT_PID, 0), { code: "ESRCH" });
  const container = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-prune-superseded-"),
  );
  const root = path.join(container, "plugins");
  const now = Date.now();
  const age = (file: string, days: number): string => {
    const time = new Date(now - days * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, time, time);
    return file;
  };
  const write = (file: string, days: number): string => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "unfinished");
    return age(file, days);
  };
  const prune = (): void => prunePluginCacheRoot(root, { force: true, now });
  const present = (locations: Record<string, string>): string[] =>
    Object.keys(locations).filter((name) => fs.existsSync(locations[name]!));

  // 1. Coordination directories.
  fs.mkdirSync(root);
  const lock = (name: string): string => path.join(root, `${name}.lock`);
  /** Take and release a key; the record then names a holder that ended. */
  const used = (name: string, pid: number = ABSENT_PID): string => {
    const lease = acquirePluginBuildLock(lock(name));
    assert.ok(lease, `${name} is free`);
    assert.equal(releasePluginBuildLock(lock(name), lease), true);
    const record = path.join(
      `${lock(name)}.v3`,
      "retired",
      lease.generation,
      "owner.json",
    );
    fs.writeFileSync(
      record,
      JSON.stringify({
        ...(JSON.parse(fs.readFileSync(record, "utf8")) as object),
        pid,
      }),
    );
    return `${lock(name)}.v3`;
  };
  const binary = path.join(root, "binary");
  write(path.join(binary, "plugin"), 0);
  const keys = {
    superseded: used("superseded"),
    binary: used("binary"),
    living: used("living", process.pid),
    guarded: used("guarded"),
    held: used("held"),
  };
  write(path.join(keys.guarded, ".ttsc-native-retirements", "guard.json"), 0);
  const lease = acquirePluginBuildLock(lock("held"));
  assert.ok(lease);
  // A link to a directory outside the cache, with a file of a killed waiter.
  const outside = write(path.join(container, "outside", "clock-0a"), 31);
  fs.symlinkSync(path.dirname(outside), `${lock("linked")}.v3`, "junction");
  prune();
  assert.deepEqual(present(keys), ["binary", "living", "guarded", "held"]);
  assert.equal(
    fs.readdirSync(path.join(keys.guarded, "retired")).length,
    1,
    "a native build protects the history too",
  );
  assert.equal(fs.existsSync(outside), true, "a link leads nowhere");
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes("candidate-")),
    [],
    "the removed directory is deleted, not only moved",
  );
  assert.equal(
    fs
      .readFileSync(path.join(keys.held, "current", "generation"), "utf8")
      .trim(),
    lease.generation,
  );
  assert.equal(releasePluginBuildLock(lock("held"), lease), true);

  // 2. The key of a removed directory.
  assert.equal(
    acquirePluginBuildLock(lock("superseded"), () => undefined),
    null,
  );
  assert.equal(fs.existsSync(keys.superseded), false);
  const again = acquirePluginBuildLock(lock("superseded"));
  assert.ok(again);
  assert.equal(releasePluginBuildLock(lock("superseded"), again), true);

  // 3. Another build around the collector's own acquisition.
  /** Prune while `step` runs in place of taking the key of `name`. */
  const pruneAround = (
    name: string,
    step: (take: () => PluginBuildLockLease | null) => PluginBuildLockLease,
  ): PluginBuildLockLease => {
    let other: PluginBuildLockLease | null = null;
    prunePluginCacheRoot(root, {
      acquireRoot: (lockDir, acquire) => {
        if (lockDir !== lock(name)) return acquire(lockDir);
        let taken: PluginBuildLockLease | null = null;
        other = step(() => (taken = acquire(lockDir)));
        return taken;
      },
      force: true,
      now,
    });
    assert.ok(other, `the collector takes the key of ${name}`);
    return other;
  };
  const take = (name: string): PluginBuildLockLease => {
    const lease = acquirePluginBuildLock(lock(name));
    assert.ok(lease, `${name} is free`);
    return lease;
  };
  const finished = used("finished");
  const builder = pruneAround("finished", (acquire) => {
    // The build ends before the collector has the key; its process lives on.
    const lease = take("finished");
    assert.equal(releasePluginBuildLock(lock("finished"), lease), true);
    assert.ok(acquire());
    return lease;
  });
  assert.ok(
    fs.existsSync(path.join(finished, "retired", builder.generation)),
    "the history of a living builder stays",
  );
  const lost = used("lost");
  const successor = pruneAround("lost", (acquire) => {
    // The collector stands still: its key is given up, its history collected
    // and the key taken by a build that has published nothing yet.
    const own = acquire();
    assert.ok(own);
    assert.equal(releasePluginBuildLock(lock("lost"), own), true);
    fs.rmSync(path.join(lost, "retired", own.generation), { recursive: true });
    return take("lost");
  });
  assert.equal(
    fs.readFileSync(path.join(lost, "current", "generation"), "utf8").trim(),
    successor.generation,
    "the build that holds the key keeps its directory",
  );
  assert.equal(releasePluginBuildLock(lock("lost"), successor), true);

  // 4. Unfinished files.
  const go = path.join(container, "go-build");
  const name = `.metadata.${ABSENT_PID}-0a.tmp`;
  const files = {
    cacheOld: write(path.join(root, name), 31),
    cacheRecent: write(path.join(root, `${name}.tmp`), 29),
    entryOld: write(path.join(binary, `plugin.${ABSENT_PID}.1.tmp`), 31),
    entryRecent: write(path.join(binary, `plugin.${ABSENT_PID}.2.tmp`), 29),
    entryPublished: write(path.join(binary, "published"), 31),
    entryDirectory: path.dirname(
      write(path.join(binary, "directory.tmp", "file"), 31),
    ),
    goOld: write(path.join(go, name), 31),
    goRecent: write(path.join(go, `${name}.tmp`), 29),
  };
  age(files.entryDirectory, 31);
  // Its only date is the directory's own.
  const unused = path.join(root, "unused");
  write(path.join(unused, `plugin.${ABSENT_PID}.1.tmp`), 31);
  age(unused, 31);
  prune();
  pruneGoBuildCacheRoot(go, { force: true, now });
  assert.deepEqual(present(files), [
    "cacheRecent",
    "entryRecent",
    "entryPublished",
    "entryDirectory",
    "goRecent",
  ]);
  assert.equal(fs.existsSync(unused), false, "it was unused for a month");
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
