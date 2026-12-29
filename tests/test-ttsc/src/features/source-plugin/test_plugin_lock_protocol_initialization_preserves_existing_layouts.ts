import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { cacheEntryExists } from "../../../../../packages/ttsc/src/internal/cacheEntryExists";
import { isContendedCandidateRename } from "../../../../../packages/ttsc/src/internal/isContendedCandidateRename";
import { retireLockDirectory } from "../../../../../packages/ttsc/src/internal/retireLockDirectory";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies the lock of a plugin build accepts only its own layout.
 *
 * Taking a foreign layout for its own, or a refused file for a removed cache,
 * would break the exclusion or never end.
 *
 * 1. Acquire a lock on an absent path, deny a second acquisition, and acquire
 *    again after the release over the same layout.
 * 2. Acquire over a foreign layout, and require a refusal that leaves its files.
 *    Refuse a file at the lock's path, and a folder nobody may write into.
 *    Acquire beside a lock of a version before 0.31, whose cache keys no later
 *    version shares (samchon/ttsc#3986).
 * 3. Remove the cache before each acquisition, and require at most three
 *    recreations.
 * 4. Classify the error codes of a contended rename, and retire a generation below
 *    a regular file.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual acquisition publishes the marker, denies a second live acquisition and preserves that root after release and reacquisition. A nonempty foreign directory causes an actual refusal of the native rename without a lease or the deletion of foreign bytes.
 * @evidence contracts/testing.md#independent-expectations The marker bytes that every version sharing the cache expects, a foreign sentinel and the preserved listings are literals. Authored error objects test the classification only and are never substituted for an actual rename result.
 * @evidence contracts/testing.md#distinguishing-cases An absent path, the own layout and a foreign marker separate the three starts. A removed cache that the last allowed recreation restores differs from one that stays absent, and a refusal asks for no recreation. A file in the lock's place is refused, while a lock directory of a former version beside it denies nothing. A path below a regular file is absent for the entry check and the retirement, while the file itself exists.
 * @evidence contracts/testing.md#execution-ownership The lock works on temporary directories in process. No compiler and no other process runs. The units of `DirectoryLock` own the parts that all locks share.
 */
export function test_plugin_lock_protocol_initialization_preserves_existing_layouts(): void {
  const root = TestProject.tmpdir("ttsc-protocol-layout-");
  const entry = (name: string): string => path.join(root, name);

  // 1. Its own layout.
  const lock = pluginBuildLock(entry("normal"));
  assert.equal(lock.directory, `${entry("normal")}.lock.v3`);
  const marker = path.join(lock.directory, "protocol-v3");
  const original = AuthoredLock.acquire(lock);
  assert.equal(fs.readFileSync(marker, "utf8"), "ttsc-plugin-build-lock-v3\n");
  assert.equal(lock.acquire(), "held");
  assert.equal(lock.release(original), true);
  const next = AuthoredLock.acquire(lock);
  assert.notEqual(next.generation, original.generation);
  assert.equal(fs.readFileSync(marker, "utf8"), "ttsc-plugin-build-lock-v3\n");
  assert.equal(lock.release(next), true);

  // 2. Something else in its place, or beside it.
  let recreations = 0;
  const foreign = pluginBuildLock(entry("foreign"), () => void ++recreations);
  TestProject.writeFiles(foreign.directory, {
    "protocol-v3": "foreign protocol\n",
    sentinel: "must remain\n",
  });
  assert.throws(() => foreign.acquire(), {
    message: `ttsc plugin build lock is of another kind: ${foreign.directory}`,
  });
  assert.equal(recreations, 0, "a refusal is not a removed cache");
  assert.deepEqual(
    fs
      .readdirSync(foreign.directory)
      .sort()
      .map((name) =>
        fs.readFileSync(path.join(foreign.directory, name), "utf8"),
      ),
    ["foreign protocol\n", "must remain\n"],
  );
  const file = pluginBuildLock(entry("file"));
  fs.writeFileSync(file.directory, "foreign\n");
  assert.throws(() => file.acquire(), {
    message: `ttsc plugin build lock is no ordinary directory: ${file.directory}`,
  });
  assert.equal(fs.readFileSync(file.directory, "utf8"), "foreign\n");
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes("candidate-")),
    [],
    "a refusal leaves nothing behind",
  );
  // No version that shares this cache locks the path without a version.
  const former = `${entry("former")}.lock`;
  fs.mkdirSync(former);
  const beside = pluginBuildLock(entry("former"));
  assert.equal(beside.release(AuthoredLock.acquire(beside)), true);
  assert.deepEqual(fs.readdirSync(former), []);
  // Root may write into every folder, and Windows ignores the mode.
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const closed = pluginBuildLock(entry("closed"), () => void ++recreations);
    assert.equal(closed.release(AuthoredLock.acquire(closed)), true);
    fs.chmodSync(closed.directory, 0o555);
    try {
      assert.throws(() => closed.acquire(), { code: "EACCES" });
      assert.equal(recreations, 0, "a closed folder is not a removed one");
    } finally {
      fs.chmodSync(closed.directory, 0o755);
    }
  }

  // 3. The cache is removed before its lock is taken, and again after each of
  // the first recreations (samchon/ttsc#2853).
  const cache = entry("removed");
  const cleaned = (lasting: number) => {
    recreations = 0;
    return pluginBuildLock(path.join(cache, "key"), () => {
      if (++recreations === lasting) fs.mkdirSync(cache);
    });
  };
  assert.throws(() => cleaned(4).acquire(), { code: "ENOENT" });
  assert.equal(recreations, 3, "the removals are not followed forever");
  const restored = cleaned(3);
  assert.equal(restored.release(AuthoredLock.acquire(restored)), true);
  assert.equal(recreations, 3);

  // 4. A refused publication is contention only for the codes of an occupied
  // name, and a path below a file is as absent as one nothing was written at.
  assert.deepEqual(
    [
      ...["EEXIST", "ENOTEMPTY", "EACCES", "EPERM"],
      ...["EIO", "ENOENT", "ENOSPC", "EBUSY", "", undefined],
    ].filter((code) => isContendedCandidateRename({ code })),
    ["EEXIST", "ENOTEMPTY", "EACCES", "EPERM"],
  );
  assert.equal(isContendedCandidateRename(new Error("unclassified")), false);
  const below = path.join(foreign.directory, "sentinel", "current");
  assert.equal(cacheEntryExists(path.dirname(below)), true);
  assert.equal(cacheEntryExists(below), false);
  assert.throws(
    () => cacheEntryExists(path.join(root, "a\0b")),
    { code: "ERR_INVALID_ARG_VALUE" },
    "a place nobody can look at is not absent",
  );
  assert.equal(
    retireLockDirectory(below, path.join(root, "retired"), () =>
      assert.fail("an absent generation is not waited for"),
    ),
    false,
  );
}
