import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import type { createConfigLoaderTempDirectory } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a TEMP inside the user's repository never receives lint config
 * evaluator scratch, because files there would appear as untracked changes.
 *
 * 1. Build a repository with `.git`, an installation, a project in `packages/app`
 *    and a `tmp` directory beside it.
 * 2. Allocate with the system temp at that sibling `tmp` and at the repository's
 *    `packages` ancestor, and assert the scratch lands in the installation
 *    cache.
 * 3. Repeat in a child whose TEMP, TMP, TMPDIR and LOCALAPPDATA name the sibling
 *    `tmp`, so the ambient candidates are refused too.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the built allocator directly and through a child process with its environment as input, then checks the physical scratch parent and that no repository directory outside the installation gained entries.
 * @evidence contracts/testing.md#independent-expectations The authored repository layout defines the expected installation cache parent and the repository directories that must stay empty, independent of the allocator.
 * @evidence contracts/testing.md#distinguishing-cases A sibling TEMP, an ancestor TEMP inside the repository and ambient TEMP variables each reached the repository before the boundary check; the installation cache remains the accepted owner.
 * @evidence contracts/testing.md#execution-ownership This utility case calls only the built allocator over a TestProject-owned temporary repository and starts one Node child without a compiler, evaluator or native plugin.
 */
export function test_lint_config_loader_keeps_scratch_out_of_repository(): void {
  const repository = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-lint-scratch-repository-"),
  );
  const project = path.join(repository, "packages", "app");
  const sibling = path.join(repository, "tmp");
  const config = path.join(project, "lint.config.ts");
  const installation = path.join(repository, "node_modules");
  fs.mkdirSync(path.join(repository, ".git"));
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(sibling);
  fs.mkdirSync(installation);
  fs.writeFileSync(config, "export default {};\n", "utf8");

  const library = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "lint",
    "lib",
    "createTtscPlugin.js",
  );
  const allocate = (
    TestProject.REQUIRE_FROM_TEST(library) as {
      createConfigLoaderTempDirectory: typeof createConfigLoaderTempDirectory;
    }
  ).createConfigLoaderTempDirectory;
  const expected = path.join(installation, ".cache");
  const expectInstallation = (directory: string): void => {
    try {
      assert.equal(path.dirname(directory), expected);
    } finally {
      fs.rmdirSync(directory);
    }
    assert.deepEqual(fs.readdirSync(sibling), []);
    assert.deepEqual(fs.readdirSync(path.join(repository, "packages")), [
      "app",
    ]);
    assert.deepEqual(fs.readdirSync(project), ["lint.config.ts"]);
  };

  expectInstallation(allocate(config, sibling, "", project));
  expectInstallation(
    allocate(config, path.join(repository, "packages"), "", project),
  );

  const child = spawnSync(
    process.execPath,
    [
      "-e",
      'const [library, config, temp, project] = process.argv.slice(1); process.stdout.write(require(library).createConfigLoaderTempDirectory(config, temp, "", project));',
      library,
      config,
      sibling,
      project,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        LOCALAPPDATA: sibling,
        TEMP: sibling,
        TMP: sibling,
        TMPDIR: sibling,
        TTSC_PLUGIN_DESCRIPTOR_LOAD: "0",
      },
      windowsHide: true,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  expectInstallation(child.stdout);
}
