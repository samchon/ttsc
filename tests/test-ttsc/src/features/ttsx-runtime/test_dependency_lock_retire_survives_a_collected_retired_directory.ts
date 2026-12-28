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
 * 1. Acquire a generation and remove `retired`, as a collector would.
 * 2. Remove `retired` after every creation: the retirement gives up after three
 *    and leaves the generation held.
 * 3. Remove it after the first creation alone: the second one lets the retirement
 *    succeed and leaves `current` free. A later retirement of that generation
 *    fails, and so does an observer of it.
 * 4. Refuse a name that is no generation. Let the lock go during a retirement, and
 *    let the system refuse the directory: only the second one is an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The real retirement runs against a real lock; the interference is the same rmdir the collector performs, at the one point it can hurt.
 * @evidence contracts/testing.md#independent-expectations A released generation leaves no `current`, and a generation that does not hold cannot retire, independently of the retry. The documented bound gives the three creations.
 * @evidence contracts/testing.md#distinguishing-cases A directory collected every time, one collected once and a generation that no longer holds separate the bound, the retry and the authority. A lock that is gone frees nothing, while a refused directory would leave the generation held without a word.
 * @evidence contracts/testing.md#execution-ownership A unit test in its own temporary folder; it supplies the directory operation of its own calls and replaces no global.
 */
export const test_dependency_lock_retire_survives_a_collected_retired_directory =
  (): void => {
    const lock = path.join(TestProject.tmpdir("ttsc-lock-retire-"), "x.lock");
    const lease = acquireDependencyBuildLock(lock);
    assert.ok(lease);
    const current = path.join(lock, "current");
    fs.rmdirSync(path.join(lock, "retired"));
    /** Retire while a collector removes the first `collected` directories. */
    const retire = (collected: number): { created: number; done: boolean } => {
      let created = 0;
      const done = DependencyBuildLockProtocol.retireDependencyBuildLock(
        lock,
        lease.generation,
        (directory) => {
          fs.mkdirSync(directory);
          if (++created <= collected) fs.rmdirSync(directory);
        },
      );
      return { created, done };
    };
    assert.deepEqual(retire(Infinity), { created: 3, done: false });
    assert.equal(fs.existsSync(current), true, "the generation is still held");
    assert.equal(
      DependencyBuildLockProtocol.retireDependencyBuildLock(lock, "../x"),
      false,
    );
    for (const [code, refused] of [
      ["ENOENT", false],
      ["EACCES", true],
    ] as const) {
      const retireInto = (): boolean =>
        DependencyBuildLockProtocol.retireDependencyBuildLock(
          lock,
          lease.generation,
          () => {
            throw Object.assign(new Error(code), { code });
          },
        );
      if (refused) assert.throws(retireInto, { code });
      else assert.equal(retireInto(), false);
      assert.equal(fs.existsSync(current), true, code);
    }
    assert.deepEqual(retire(1), { created: 2, done: true });
    assert.equal(fs.existsSync(current), false);
    assert.equal(
      DependencyBuildLockProtocol.retireDependencyBuildLock(
        lock,
        lease.generation,
      ),
      false,
      "a generation that no longer holds cannot retire",
    );
    assert.equal(
      DependencyBuildLockProtocol.registerObserver(lock, lease.generation),
      false,
      "nobody observes a generation that no longer holds",
    );
    assert.equal(fs.existsSync(current), false);
  };
