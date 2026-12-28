import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a run whose lock folder a collection removed at that moment finds
 * the lock free and takes it (samchon/ttsc#3910).
 *
 * 1. Remove the folder right after it was prepared: no lock was obtained, nothing
 *    is left, and the lock counts as free.
 * 2. Ask again: the lock is taken in the new folder.
 * 3. Refuse the private folder for another reason: that is an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The production acquisition and inspection run over a real folder that is removed as the collection removes it.
 * @evidence contracts/testing.md#independent-expectations Nobody holds a lock whose folder is gone, so asking again must succeed.
 * @evidence contracts/testing.md#distinguishing-cases A removed folder and a path that no system accepts fail the same step with different codes.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary folder and starts nothing.
 */
export function test_dependency_lock_asks_again_after_a_collection_removed_its_folder(): void {
  const root = TestProject.tmpdir("ttsc-lock-collected-");
  const lock = path.join(root, "entry.lock");
  let prepared = 0;
  const collected = acquireDependencyBuildLock(lock, (directory) => {
    ++prepared;
    fs.mkdirSync(path.join(directory, "retired"), { recursive: true });
    fs.rmdirSync(path.join(directory, "retired"));
    fs.rmdirSync(directory);
  });
  assert.equal(collected, null);
  assert.equal(prepared, 1);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.deepEqual(inspectDependencyBuildLock(lock, Date.now()), {
    state: "released",
  });

  const lease = acquireDependencyBuildLock(lock);
  assert.ok(lease);
  assert.equal(releaseDependencyBuildLock(lock, lease), true);

  assert.throws(
    () =>
      acquireDependencyBuildLock(path.join(root, "a\0b.lock"), () => undefined),
    { code: "ERR_INVALID_ARG_VALUE" },
  );
}
