import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an unreadable id cannot silently strand a plugin build lock (#3387).
 *
 * 1. Hide the id and check the cleanup error and the end of renewal.
 * 2. Restore it and release the original generation.
 * 3. Refuse a blocked retirement while the same generation still stands.
 * 4. Interrupt one read with and without a change of holder.
 *
 * @evidence contracts/testing.md#behavioral-verification Release sees a real missing generation file. The retirement reader also encounters a one-read refusal and a real handoff.
 * @evidence contracts/testing.md#independent-expectations A failed release must report uncertainty and stop the finished task's renewal. Only the original holder may move its own directory.
 * @evidence contracts/testing.md#distinguishing-cases Persistent failure, transient failure, replacement and an already retired generation exercise distinct retirement decisions.
 * @evidence contracts/testing.md#execution-ownership This source-plugin unit owns its lock and supplies a synchronous renewal handle. It starts no compiler or worker.
 */
export function test_plugin_lock_release_confirms_the_current_generation(): void {
  const lock = path.join(TestProject.tmpdir("ttsc-release-"), "plugin.lock");
  const root = `${lock}.v3`;
  const current = path.join(root, "current");
  const marker = path.join(current, "generation");
  const hidden = path.join(root, "hidden");
  const held = acquirePluginBuildLock(lock);
  assert.ok(held);
  let stops = 0;
  LockHolder.sustain(root, held.generation, () => () => ++stops);
  fs.renameSync(marker, hidden);
  try {
    assert.throws(
      () => releasePluginBuildLock(lock, held),
      /has no valid generation/,
      "dropped an unconfirmed generation",
    );
    assert.equal(stops, 1);
    assert.ok(fs.existsSync(path.join(root, `holder-${held.generation}`)));
  } finally {
    fs.renameSync(hidden, marker);
    assert.equal(releasePluginBuildLock(lock, held), true);
  }
  assert.equal(stops, 1);
  assert.equal(releasePluginBuildLock(lock, held), false);

  const blocked = acquirePluginBuildLock(lock);
  assert.ok(blocked);
  const occupied = path.join(root, "retired", blocked.generation);
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "occupied"), "other");
  try {
    assert.throws(() => releasePluginBuildLock(lock, blocked), /remains held/);
    assert.equal(LockRecord.generation(current), blocked.generation);
  } finally {
    fs.renameSync(occupied, path.join(root, "aside"));
    assert.equal(releasePluginBuildLock(lock, blocked), true);
  }

  for (const replace of [false, true]) {
    const first = acquirePluginBuildLock(lock);
    assert.ok(first);
    let successor: ReturnType<typeof acquirePluginBuildLock> = null;
    let reads = 0;
    try {
      const retired = PluginBuildLockProtocol.retireV3PluginBuildLock(
        root,
        first.generation,
        (directory) => {
          if (++reads !== 1) return LockRecord.generation(directory);
          if (replace) {
            assert.equal(releasePluginBuildLock(lock, first), true);
            successor = acquirePluginBuildLock(lock);
            assert.ok(successor);
          }
          return null;
        },
      );
      assert.equal(reads, 2);
      assert.equal(retired, !replace);
      assert.equal(fs.existsSync(current), replace);
    } finally {
      if (successor !== null)
        assert.equal(releasePluginBuildLock(lock, successor), true);
      releasePluginBuildLock(lock, first);
    }
  }
}
