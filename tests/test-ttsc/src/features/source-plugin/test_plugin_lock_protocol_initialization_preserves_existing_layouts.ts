import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { cacheEntryExists } from "../../../../../packages/ttsc/src/internal/cacheEntryExists";
import { isContendedCandidateRename } from "../../../../../packages/ttsc/src/internal/isContendedCandidateRename";
import { retireLockDirectory } from "../../../../../packages/ttsc/src/internal/retireLockDirectory";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies protocol initialization accepts only a recognized v3 layout.
 *
 * Taking a foreign layout for its own, or a refused rename for a removed cache,
 * would break the exclusion or never end.
 *
 * 1. Acquire a lock on an absent path, deny a second acquisition, and acquire
 *    again after the release over the same layout.
 * 2. Acquire over a foreign layout, and require a refusal that leaves its files.
 * 3. Refuse a file at the lock's path, one in the place of its holder, and a
 *    protocol folder nobody may write into. Both files keep their bytes.
 *    Acquire beside a lock of a version before 0.31, whose cache keys no later
 *    version shares (samchon/ttsc#3986).
 * 4. Remove the cache before each acquisition, and require at most three
 *    recreations.
 * 5. Classify the error codes of a missing path and of a contended rename, and
 *    retire a generation below a regular file.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual acquisition publishes the v3 marker, denies a second live acquisition and preserves that root after release/reacquisition. A nonempty foreign protocol directory causes actual native rename failure without a lease or foreign-byte deletion. The destination-occupancy classifier uses actual absent/present paths independently of protocol recognition.
 * @evidence contracts/testing.md#independent-expectations Literal marker bytes, a foreign sentinel, null second acquisition, preserved directory listing and zero abandoned sibling candidates define the expectations. Authored errno objects test classification only and are never substituted for an actual rename result.
 * @evidence contracts/testing.md#distinguishing-cases Absent destination, valid v3 layout and foreign marker distinguish occupancy from recognition. EPERM/EACCES require actual destination presence while EEXIST/ENOTEMPTY alone classify occupancy. A path below a regular file is absent for the entry check and the retirement, while the file itself exists. A removed lock folder that the last allowed recreation restores differs from one that stays absent, and a refused rename asks for no recreation. A file in the lock's place is refused, while a lock directory of a former version beside it denies nothing. Foreign contents remain intact after real native rejection. Native permission denial and simultaneous initialization are not certified by these sequential rows.
 * @evidence contracts/testing.md#execution-ownership Actual source lock owner and native filesystem operate directly in process on two temporary lock identities. No compiler, Node child, fake filesystem, method replacement or OS permission mutation is used. Existing lock owners retain stale-generation/observer/pruning coverage; a separate bounded scratch experiment may observe actual simultaneous initialization.
 */
export function test_plugin_lock_protocol_initialization_preserves_existing_layouts(): void {
  const root = TestProject.tmpdir("ttsc-protocol-layout-");
  const lock = path.join(root, "normal.lock");
  const protocol = PluginBuildLockProtocol.pluginBuildLockProtocolDir(lock);
  for (const code of ["EPERM", "EACCES"])
    assert.equal(
      PluginBuildLockProtocol.isRenameDestinationOccupied({ code }, protocol),
      false,
    );
  assert.equal(
    PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocol),
    false,
  );
  const original = acquirePluginBuildLock(lock);
  assert.ok(original);
  try {
    assert.equal(
      fs.readFileSync(path.join(protocol, "protocol-v3"), "utf8"),
      "ttsc-plugin-build-lock-v3\n",
    );
    assert.equal(
      PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocol),
      true,
    );
    for (const code of ["EPERM", "EACCES", "EEXIST", "ENOTEMPTY"])
      assert.equal(
        PluginBuildLockProtocol.isRenameDestinationOccupied({ code }, protocol),
        true,
      );
    assert.equal(acquirePluginBuildLock(lock), null);
  } finally {
    releasePluginBuildLock(lock, original);
  }
  assert.equal(
    PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocol),
    true,
  );
  const next = acquirePluginBuildLock(lock);
  assert.ok(next);
  try {
    assert.notEqual(next.generation, original.generation);
    assert.equal(
      fs.readFileSync(path.join(protocol, "protocol-v3"), "utf8"),
      "ttsc-plugin-build-lock-v3\n",
    );
  } finally {
    releasePluginBuildLock(lock, next);
  }
  const foreignLock = path.join(root, "foreign.lock");
  const foreign =
    PluginBuildLockProtocol.pluginBuildLockProtocolDir(foreignLock);
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, "protocol-v3"), "foreign protocol\n");
  fs.writeFileSync(path.join(foreign, "sentinel"), "must remain\n");
  assert.equal(
    PluginBuildLockProtocol.isRenameDestinationOccupied(
      { code: "EPERM" },
      foreign,
    ),
    true,
  );
  assert.equal(
    PluginBuildLockProtocol.isPluginBuildLockProtocolV3(foreign),
    false,
  );
  let recreations = 0;
  assert.throws(() =>
    acquirePluginBuildLock(foreignLock, undefined, () => void ++recreations),
  );
  assert.equal(recreations, 0, "a refusal is not a removed cache");
  assert.deepEqual(fs.readdirSync(foreign).sort(), ["protocol-v3", "sentinel"]);
  assert.equal(
    fs.readFileSync(path.join(foreign, "protocol-v3"), "utf8"),
    "foreign protocol\n",
  );
  assert.equal(
    fs.readFileSync(path.join(foreign, "sentinel"), "utf8"),
    "must remain\n",
  );
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.includes(".candidate-")),
    [],
  );
  // A file at the lock's own path is no layout.
  const file = path.join(root, "file.lock");
  fs.writeFileSync(`${file}.v3`, "foreign\n");
  assert.equal(
    PluginBuildLockProtocol.isPluginBuildLockProtocolV3(`${file}.v3`),
    false,
  );
  assert.throws(() => acquirePluginBuildLock(file), {
    message: `ttsc plugin build lock is no ordinary directory: ${file}.v3`,
  });
  assert.equal(fs.readFileSync(`${file}.v3`, "utf8"), "foreign\n");
  // A file in the place of the holder keeps its bytes, and nobody holds a lock.
  const current = path.join(protocol, "current");
  fs.writeFileSync(current, "foreign\n");
  assert.equal(acquirePluginBuildLock(lock), null);
  assert.equal(fs.readFileSync(current, "utf8"), "foreign\n");
  assert.deepEqual(
    [...fs.readdirSync(root), ...fs.readdirSync(protocol)].filter((name) =>
      name.includes("candidate-"),
    ),
    [],
    "a refusal leaves nothing behind",
  );
  // No version that shares this cache locks the path without a version.
  const former = path.join(root, "former.lock");
  fs.mkdirSync(former);
  const beside = acquirePluginBuildLock(former);
  assert.ok(beside, "a lock of a former version holds nothing back");
  assert.deepEqual(fs.readdirSync(former), []);
  assert.equal(releasePluginBuildLock(former, beside), true);
  // Root may write into every folder, and Windows ignores the mode.
  if (process.platform !== "win32" && process.getuid?.() !== 0)
    assert.throws(
      () =>
        acquirePluginBuildLock(path.join(root, "closed.lock"), (directory) =>
          fs.mkdirSync(directory, { mode: 0o555 }),
        ),
      { code: "EACCES" },
      "a folder that refuses a candidate is not a removed one",
    );
  // The cache is removed before its lock is taken, and again after each of the
  // first recreations (samchon/ttsc#2853).
  const cache = path.join(root, "removed");
  const cleaned = path.join(cache, "key.lock");
  const acquire = (lasting: number) => {
    recreations = 0;
    return acquirePluginBuildLock(cleaned, undefined, () => {
      if (++recreations === lasting) fs.mkdirSync(cache);
    });
  };
  assert.throws(() => acquirePluginBuildLock(cleaned), { code: "ENOENT" });
  assert.throws(() => acquire(4), { code: "ENOENT" });
  assert.equal(recreations, 3, "the removals are not followed forever");
  const lease = acquire(3);
  assert.ok(lease);
  assert.equal(recreations, 3);
  assert.equal(releasePluginBuildLock(cleaned, lease), true);
  // A path below a file is as absent as one nothing was written at.
  assert.deepEqual(
    ["ENOENT", "ENOTDIR", "EACCES", "EPERM"].map((code) =>
      PluginBuildLockProtocol.isMissingPathError({ code }),
    ),
    [true, true, false, false],
  );
  // A refused publication is contention only for the codes of an occupied name.
  assert.deepEqual(
    [
      ...["EEXIST", "ENOTEMPTY", "EACCES", "EPERM"],
      ...["EIO", "ENOENT", "ENOSPC", "EBUSY", "", undefined],
    ].filter((code) => isContendedCandidateRename({ code })),
    ["EEXIST", "ENOTEMPTY", "EACCES", "EPERM"],
  );
  assert.equal(isContendedCandidateRename(new Error("unclassified")), false);
  const below = path.join(foreign, "sentinel", "current");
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
