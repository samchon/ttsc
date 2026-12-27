import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runtimeExecutableIdentity } from "../../../../../packages/ttsc/src/internal/runtimeExecutableIdentity";
import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an executable key survives a change-time-only update.
 *
 * Windows updates a new executable's ctime when it runs, so every consumer that
 * compares a compiler key across a launch needs a key without ctime.
 *
 * 1. Reject publication at the change tick, then verify settled reuse.
 * 2. Add a hardlink and compare the default identity.
 * 3. Change same-size bytes under the original mtime and then replace the file.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the executable fingerprint with a real record store before and after metadata, content and inode transitions. An equal change tick prevents publication. Settled metadata reuses the record, and changed ctime requires a new digest while keeping the default key.
 * @evidence contracts/testing.md#independent-expectations A literal digest stored in the observed record distinguishes lookup from a fresh read. A hardlink changes ctime with the same inode, bytes, mode and mtime. Authored bytes and native inode observations distinguish later changes.
 * @evidence contracts/testing.md#distinguishing-cases Link creation changes only ctime and keeps the key. Bytes changed in place with equal size and mtime change the key. A same-path replacement with equal bytes, mode and mtime changes it again.
 * @evidence contracts/testing.md#execution-ownership The named test-ttsc unit runs the fingerprint against regular files in a tracked allocation. The installed Windows runtime boundary owns first native execution and the resulting cold/warm cache verdict.
 */
export function test_runtime_executable_identity_preserves_cross_command_authority(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ compiler: "first", next: "other" }),
  );
  const compiler = path.join(root, "compiler");
  const next = path.join(root, "next");
  const stamp = new Date("2020-01-01T00:00:00.000Z");
  fs.utimesSync(compiler, stamp, stamp);
  fs.utimesSync(next, stamp, stamp);

  const stat = () => fs.statSync(compiler, { bigint: true });
  const key = (store?: PluginContentIdentities.Store) =>
    runtimeExecutableIdentity(compiler, store);
  const open = () => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: path.join(root, "cache"),
      env: {},
    });
    assert.ok(store);
    return store;
  };
  const before = stat();
  const original = key();
  assert.ok(original);
  assert.ok(PluginContentIdentities.settle(compiler, root));
  const store = open();
  const record = PluginContentIdentities.recordLocation(
    store,
    "executable",
    compiler,
  );
  // The restored mtime predates this reference, but the change tick is
  // still open. Another write can have the same metadata (#2197).
  const sameTick = {
    ...store,
    references: new Map([[before.dev, before.ctimeNs]]),
  };
  assert.equal(key(sameTick), original);
  assert.equal(
    fs.existsSync(record),
    false,
    "open change tick published a digest",
  );
  assert.equal(key(store), original);
  const digest = "f".repeat(64);
  const entry = PluginCacheRecord.read(record) as object;
  fs.writeFileSync(
    record,
    PluginCacheRecord.encode(record, { ...entry, digest }),
  );
  assert.equal(key(open())?.split("\0").at(-1), digest);

  // The settled change tick above also separates the link update.
  fs.linkSync(compiler, path.join(root, "second-link"));
  const linked = stat();
  assert.notEqual(linked.ctimeNs, before.ctimeNs);
  assert.deepEqual(
    [linked.ino, linked.mode, linked.size, linked.mtimeNs],
    [before.ino, before.mode, before.size, before.mtimeNs],
  );
  assert.equal(key(), original);
  assert.equal(key(open()), original);

  fs.writeFileSync(compiler, "other");
  fs.utimesSync(compiler, stamp, stamp);
  const edited = stat();
  assert.deepEqual(
    [edited.ino, edited.size, edited.mtimeNs],
    [before.ino, before.size, before.mtimeNs],
  );
  const changed = key();
  assert.ok(changed);
  assert.notEqual(changed, original);
  assert.equal(key(open()), changed);

  fs.renameSync(next, compiler);
  const replacement = stat();
  assert.notEqual(replacement.ino, edited.ino);
  assert.deepEqual(
    [replacement.mode, replacement.size, replacement.mtimeNs],
    [edited.mode, edited.size, edited.mtimeNs],
  );
  assert.equal(fs.readFileSync(compiler, "utf8"), "other");
  const replaced = key();
  assert.ok(replaced);
  assert.notEqual(replaced, changed);
}
