import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a plugin build gets every Go module of the ttsc package, or an error
 * that names the folder ttsc could not list.
 *
 * A skipped folder left its modules out of the build. Go then reported a
 * missing package, which says nothing about the folder.
 *
 * 1. Find the modules of a package at each depth, and none beside its two trees.
 * 2. Leave out the package's own module, then both trees.
 * 3. Put a file in the place of a tree. Where permissions refuse, also close a
 *    folder below one.
 *
 * @evidence contracts/testing.md#behavioral-verification findTtscOverlayDirs lists real folders below the package folder it is given.
 * @evidence contracts/testing.md#independent-expectations The modules are the folders this unit gives a go.mod below shim and bridge. The errors are those the system defines for a file and for a closed folder.
 * @evidence contracts/testing.md#distinguishing-cases A folder without a go.mod, a go.mod that is a folder and a module outside both trees stay out. An absent tree is no error, unlike one that cannot be listed.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder that starts nothing.
 */
export function test_ttsc_modules_are_all_found_or_the_folder_is_named(): void {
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
      assert.throws(find, { code: "EACCES", path: at("shim/ast/deep") });
    } finally {
      fs.chmodSync(at("shim/ast/deep"), 0o755);
    }
  }
  fs.rmSync(at("shim"), { recursive: true });
  fs.writeFileSync(at("shim"), "no folder");
  assert.throws(find, { code: "ENOTDIR", path: at("shim") });
  fs.rmSync(at("shim"));
  fs.rmSync(at("bridge"), { recursive: true });
  assert.deepEqual(find(), []);
}
