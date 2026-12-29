import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { pruneGoBuildCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/pruneGoBuildCacheRoot";
import { prunePluginCacheRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePluginCacheRoot";
import type { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies nothing of a superseded plugin key stays in the cache for good.
 *
 * Every plugin source change makes a new key. The binary of the old one was
 * evicted, but its coordination directory stayed, one for each key a project
 * ever had, and so did the unfinished files of killed writers.
 *
 * 1. Leave coordination directories whose holders ended or released them: one goes
 *    when its binary is gone, also with the record of a command that a killed
 *    earlier version left. It stays while the binary exists, a holder that lost
 *    it lives, or somebody holds the lock, who keeps it. A link in its place is
 *    not followed.
 * 2. Acquire the removed key again: it starts anew.
 * 3. Leave unfinished files 29 and 31 days old in the cache, in an entry in use
 *    and in the Go cache: only the older ones go, and neither a published file
 *    nor a directory of that name does. Removing one does not renew an unused
 *    entry.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped lock operations write the directories and the shipped collectors run over them; the surviving paths are compared.
 * @evidence contracts/testing.md#independent-expectations A pid the case itself finds absent is the ended holder, and authored ages around a month decide the files.
 * @evidence contracts/testing.md#distinguishing-cases Each kept directory differs from the removed one in one fact, and each kept file in its age, name or kind. What another process does during a removal belongs to the units of `DirectoryLock`.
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
  const lock = (name: string): DirectoryLock =>
    pluginBuildLock(path.join(root, name));
  /** Take a key from a holder, which ended if nothing else is said. */
  const used = (name: string, pid: number = ABSENT_PID): string => {
    const key = lock(name);
    const { generation } = AuthoredLock.acquire(key);
    AuthoredLock.rewriteOwner(key, { pid });
    assert.equal(key.reclaim(generation), "retired");
    return key.directory;
  };
  const released = lock("released");
  assert.equal(released.release(AuthoredLock.acquire(released)), true);
  const binary = path.join(root, "binary");
  write(path.join(binary, "plugin"), 0);
  const keys = {
    superseded: used("superseded"),
    released: released.directory,
    binary: used("binary"),
    living: used("living", process.pid),
    recorded: used("recorded"),
    held: used("held"),
  };
  write(path.join(keys.recorded, ".ttsc-native-retirements", "guard.json"), 0);
  const lease = AuthoredLock.acquire(lock("held"));
  // A link to a directory outside the cache, with a file of a killed waiter.
  const outside = write(path.join(container, "outside", "clock-0a"), 31);
  fs.symlinkSync(path.dirname(outside), lock("linked").directory, "junction");
  prune();
  assert.deepEqual(present(keys), ["binary", "living", "held"]);
  assert.equal(fs.existsSync(outside), true, "a link leads nowhere");
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes("candidate-")),
    [],
    "the removed directory is deleted, not only moved",
  );
  assert.equal(AuthoredLock.holder(lock("held")), lease.generation);
  assert.equal(lock("held").release(lease), true);

  // 2. The key of a removed directory.
  const again = lock("superseded");
  assert.equal(again.release(AuthoredLock.acquire(again)), true);
  assert.deepEqual(fs.readdirSync(keys.superseded).sort(), [
    "protocol-v3",
    "retired",
  ]);

  // 3. Unfinished files.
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

const { ABSENT_PID } = AuthoredLock;
