import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildLockProtocol } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildLockProtocol";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies retirement survives a collector that removes the emptied `retired`
 * directory between its creation and the rename.
 *
 * The cache collector removes an idle lock's empty `retired` directory with a
 * plain rmdir. A holder retiring at that moment loses the rename's destination
 * parent; it must create the directory again instead of leaving its generation
 * held.
 *
 * 1. Acquire a generation.
 * 2. Remove `retired` right after retirement creates it, once.
 * 3. Require the retirement to succeed and leave `current` free; a stale
 *    retirement of a generation that no longer holds still fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The real retirement runs against a real lock; the interference is the same rmdir the collector performs, at the one point it can hurt.
 * @evidence contracts/testing.md#independent-expectations A released generation leaves no `current`, and a generation that does not hold cannot retire, independently of the retry.
 * @evidence contracts/testing.md#distinguishing-cases One collected directory against a holding generation, and a later retirement of a generation that no longer holds, separate the retry from authority.
 * @evidence contracts/testing.md#execution-ownership A unit test wraps fs.mkdirSync for the duration of one call and restores it in finally.
 */
export const test_dependency_lock_retire_survives_a_collected_retired_directory =
  (): void => {
    const lock = path.join(TestProject.tmpdir("ttsc-lock-retire-"), "x.lock");
    const lease = acquireDependencyBuildLock(lock);
    assert.ok(lease);
    const retired = path.join(lock, "retired");
    const original = fs.mkdirSync;
    let collected = 0;
    (fs as { mkdirSync: typeof fs.mkdirSync }).mkdirSync = ((
      target: fs.PathLike,
      options?: fs.MakeDirectoryOptions,
    ) => {
      const created = original(target, options);
      if (String(target) === retired && collected === 0) {
        collected++;
        fs.rmdirSync(retired);
      }
      return created;
    }) as typeof fs.mkdirSync;
    let retiredOnce: boolean;
    try {
      // `retired` exists from acquisition; empty it the way a collector would.
      fs.rmdirSync(retired);
      retiredOnce = DependencyBuildLockProtocol.retireDependencyBuildLock(
        lock,
        lease.generation,
      );
    } finally {
      (fs as { mkdirSync: typeof fs.mkdirSync }).mkdirSync = original;
    }
    assert.equal(collected, 1, "the collector interfered once");
    assert.equal(retiredOnce, true);
    assert.equal(fs.existsSync(path.join(lock, "current")), false);
    assert.equal(
      DependencyBuildLockProtocol.retireDependencyBuildLock(
        lock,
        lease.generation,
      ),
      false,
      "a generation that no longer holds cannot retire",
    );
  };
