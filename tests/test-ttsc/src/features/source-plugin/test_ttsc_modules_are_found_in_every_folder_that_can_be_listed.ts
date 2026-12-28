import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a plugin build gets the Go modules of the ttsc package from every
 * folder that can be listed.
 *
 * Only a plugin that imports a module of a closed folder needs that folder. An
 * error for it would stop every project with a plugin.
 *
 * 1. Find the modules of a package at each depth, and none beside its two trees.
 * 2. Leave out the package's own module, then both trees.
 * 3. Put a file in the place of a tree. Where permissions refuse, also close a
 *    folder below one. The modules of the other folders are still found.
 *
 * @evidence contracts/testing.md#behavioral-verification findTtscOverlayDirs lists real folders below the package folder it is given.
 * @evidence contracts/testing.md#independent-expectations The modules are the folders this unit gives a go.mod below shim and bridge. What is left beside a refused folder is written out.
 * @evidence contracts/testing.md#distinguishing-cases A folder without a go.mod, a go.mod that is a folder and a module outside both trees stay out. An absent tree, a file in its place and a closed folder take only their own modules away.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder that starts nothing.
 */
export function test_ttsc_modules_are_found_in_every_folder_that_can_be_listed(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-own-modules-"),
  );
  const at = (name: string): string => path.join(root, name);
  const find = () => SourcePluginWorkspace.findTtscOverlayDirs(root);
  TestProject.writeFiles(root, {
    "bridge/core/go.mod": "",
    "go.mod": "",
    "other/go.mod": "",
    "shim/ast/deep/go.mod": "",
    "shim/ast/go.mod": "",
    "shim/folder/go.mod/main.go": "",
    "shim/plain/main.go": "",
  });
  const below = ["bridge/core", "shim/ast", "shim/ast/deep"].map(at);
  assert.deepEqual(find(), [root, ...below]);
  fs.rmSync(at("go.mod"));
  assert.deepEqual(find(), below);

  // Windows and root refuse no listing by this mode.
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    fs.chmodSync(at("shim/ast/deep"), 0o000);
    try {
      assert.deepEqual(find(), below.slice(0, 2), "a closed folder");
    } finally {
      fs.chmodSync(at("shim/ast/deep"), 0o755);
    }
  }
  fs.rmSync(at("shim"), { recursive: true });
  fs.writeFileSync(at("shim"), "no folder");
  assert.deepEqual(find(), below.slice(0, 1), "a file in the place of a tree");
  fs.rmSync(at("shim"));
  fs.rmSync(at("bridge"), { recursive: true });
  assert.deepEqual(find(), []);
}
