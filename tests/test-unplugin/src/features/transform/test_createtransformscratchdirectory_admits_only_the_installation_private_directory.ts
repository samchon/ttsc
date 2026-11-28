import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { createTransformScratchDirectory } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformScratchDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that compiler scratch accepts the installation's private directory,
 * the SDK's last candidate, and still refuses every other directory inside the
 * project.
 *
 * When no system temporary directory qualifies, the SDK yields the project's
 * `node_modules/.cache/ttsc/temp`. The adapter's own worktree check treated it
 * as project scratch, so every transform failed although the SDK had a private
 * directory. A test cannot disqualify the real account temp directory, so the
 * SDK's candidate list, the adapter's collaborator, is replaced with fixed
 * candidates for the call.
 *
 * 1. Yield a project directory and then the installation's private directory: the
 *    scratch is created below the private directory and the project directory
 *    stays empty.
 * 2. Yield only a sibling below `node_modules/.cache`: the call throws without
 *    writing.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production allocator with the SDK's real installation directory and authored project directories as candidates, and asserts the created scratch's parent or the refusal.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp` layout and the fixture's own directories define the expected parent and the refused locations.
 * @evidence contracts/testing.md#distinguishing-cases The private directory after a refused project directory, and an adjacent `node_modules/.cache` sibling that must not be admitted. Scratch outside the project is owned by test_generated_tsconfig_preserves_alias_and_plugin_option_boundaries.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree; it restores the SDK's candidate list before cleanup.
 */
export function test_createtransformscratchdirectory_admits_only_the_installation_private_directory(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unplugin-installation-scratch-"),
  );
  const project = path.join(root, "project");
  const inside = path.join(project, "tmp");
  const sibling = path.join(project, "node_modules", ".cache", "other");
  for (const directory of [inside, sibling])
    fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(path.join(project, ".git"));
  const own = systemTempOutsideProject.installationTemp(project);
  assert.equal(
    own,
    path.join(project, "node_modules", ".cache", "ttsc", "temp"),
  );

  // The namespace member is the adapter's collaborator; replacing it is the
  // only way to reach the last candidate without disqualifying the real
  // account temp directory.
  const selector = systemTempOutsideProject as {
    candidates: typeof systemTempOutsideProject.candidates;
  };
  const original = selector.candidates;
  const yielding = (directories: readonly string[]) =>
    function* () {
      for (const directory of directories)
        yield { spelling: directory, directory };
    };
  try {
    selector.candidates = yielding([inside, own!]);
    const scratch = createTransformScratchDirectory(project);
    try {
      assert.equal(path.dirname(scratch), own);
      assert.equal(fs.realpathSync.native(scratch), scratch);
      assert.deepEqual(fs.readdirSync(inside), []);
    } finally {
      fs.rmdirSync(scratch);
    }

    selector.candidates = yielding([sibling]);
    assert.throws(() => createTransformScratchDirectory(project));
    assert.deepEqual(fs.readdirSync(sibling), []);
  } finally {
    selector.candidates = original;
  }
}
