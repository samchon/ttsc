import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTransformScratchDirectory } from "../../../../../packages/unplugin/src/core/transform/tsconfig/createTransformScratchDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { abandonTempDirectory } from "../../../../utils/src/abandonTempDirectory";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";

/**
 * Verifies that compiler scratch lands in the installation's private directory
 * when no system temporary directory lies outside the operation's projects.
 *
 * The SDK then yields the project's `node_modules/.cache/ttsc/temp`. The
 * adapter's own worktree check treated it as project scratch, so every
 * transform failed although the SDK had a private directory. The system
 * temporary directories are made operation project roots, the case a project
 * containing them presents.
 *
 * 1. Create scratch for a git work tree with an installation and find it below
 *    `node_modules/.cache/ttsc/temp`, in its physical spelling.
 * 2. Leave the work tree's own directories untouched.
 * 3. Find the scratch a killed bundler left there removed.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production allocator inside the SDK's project-root scope and asserts the created scratch's parent, spelling and the untouched project.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp` layout below the fixture's installation defines the expected parent.
 * @evidence contracts/testing.md#distinguishing-cases A work tree whose system temporary directories are all project roots. Scratch outside the project is owned by test_generated_tsconfig_preserves_alias_and_plugin_option_boundaries, and siblings the private directory must not admit by test_systemtempoutsideproject_ends_with_the_installation_temp.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree and removes the scratch it created.
 */
export function test_createtransformscratchdirectory_falls_back_to_the_installation_temp(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unplugin-installation-scratch-"),
  );
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  fs.mkdirSync(path.join(project, ".git"));
  const temporary = path.join(
    project,
    "node_modules",
    ".cache",
    "ttsc",
    "temp",
  );
  fs.mkdirSync(temporary, { recursive: true });
  abandonTempDirectory("ttsc-unplugin-", temporary);
  const before = fs.readdirSync(project).sort();
  const scratch = withoutSystemTemp(() =>
    createTransformScratchDirectory(project),
  );
  try {
    assert.equal(path.dirname(scratch), temporary);
    assert.equal(fs.realpathSync.native(scratch), scratch);
    assert.deepEqual(fs.readdirSync(temporary), [path.basename(scratch)]);
    assert.deepEqual(fs.readdirSync(project).sort(), before);
  } finally {
    fs.rmdirSync(scratch);
  }
}
