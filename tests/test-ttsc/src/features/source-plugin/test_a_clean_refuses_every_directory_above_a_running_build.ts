import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a clean removes no directory that holds the cache of a running
 * plugin build, however deep that cache lies.
 *
 * An explicit cache directory is removed with all it contains. The search for
 * running builds looked only at the directory and its `plugins` folder, so a
 * clean of a parent deleted the cache below the build.
 *
 * 1. Take the lock of a key, and clean the cache root and two directories above
 *    it: each clean is refused and the entry stays.
 * 2. Clean a neighbour that holds only a link to them: the link goes, and the
 *    entry stays.
 * 3. Release the lock, and clean the outermost directory: it is removed.
 *
 * @evidence contracts/testing.md#behavioral-verification The production clean and lock operations act on real files, and the refusals and the remaining files are read after them.
 * @evidence contracts/testing.md#independent-expectations The case holds the lock itself, so it decides when a build runs.
 * @evidence contracts/testing.md#distinguishing-cases The same directory is cleaned with the lock held and released, at three depths, and through a link that the removal does not follow.
 * @evidence contracts/testing.md#execution-ownership The case owns its folder and its lock, and starts no process.
 */
export function test_a_clean_refuses_every_directory_above_a_running_build(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-clean-above-build-"),
  );
  const project = path.join(root, "project");
  const shared = path.join(root, "shared");
  const team = path.join(shared, "team");
  const cache = path.join(team, "ttsc");
  const entry = path.join(cache, "plugins", "entry");
  const neighbour = path.join(root, "neighbour");
  for (const directory of [project, entry, neighbour])
    fs.mkdirSync(directory, { recursive: true });
  fs.symlinkSync(shared, path.join(neighbour, "link"), "junction");
  const clean = (cacheDir: string): string[] =>
    cleanCompilerCaches({
      projectRoot: project,
      cacheDir,
      env: {},
      userDirectory: () => path.join(root, "sessions"),
    }).removed;

  const lock = `${entry}.lock`;
  const held = acquirePluginBuildLock(lock);
  assert.ok(held);
  try {
    // 1.
    for (const directory of [cache, team, shared]) {
      assert.throws(
        () => clean(directory),
        /because pid \d+ on .* is building/,
        directory,
      );
      assert.equal(fs.existsSync(entry), true);
    }

    // 2.
    assert.ok(clean(neighbour).includes(neighbour));
    assert.equal(fs.existsSync(neighbour), false);
    assert.equal(fs.existsSync(entry), true);
  } finally {
    assert.equal(releasePluginBuildLock(lock, held), true);
  }

  // 3.
  assert.ok(clean(shared).includes(shared));
  assert.equal(fs.existsSync(shared), false);
}
