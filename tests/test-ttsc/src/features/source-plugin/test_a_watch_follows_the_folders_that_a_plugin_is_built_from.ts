import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { collectPluginSourceDirectories } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceDirectories";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch follows exactly the folders that the key of a plugin reads
 * and its build copies, because a folder too few hides an edit and one too many
 * costs a watch for nothing.
 *
 * 1. Lay a module with nested, empty and excluded folders, and require the same
 *    literal folders from the key, the copy and the watch.
 * 2. Put a link into it. The key refuses it by its path, and the copy and the
 *    watch pass over it.
 * 3. Ask about ttsc's own package, of which only the Go module is built. Require
 *    its four folders at the top, and below them the folders of the key.
 *
 * @evidence contracts/testing.md#behavioral-verification Asks the three operations that a build, its key and a watch use about one source tree, and two of them about the real package root.
 * @evidence contracts/testing.md#independent-expectations The folders of the laid tree and the top folders of ttsc are literals. Only the folders below those four are compared between two operations.
 * @evidence contracts/testing.md#distinguishing-cases The package root holds `src`, `shim` and `lib` beside its module, while a foreign module keeps folders of such names. An empty folder, a folder with the name of a backup and folders of test data stand beside each excluded name, at the top and deeper. The link shows the one question that the three answer differently.
 * @evidence contracts/testing.md#execution-ownership One in-process case over a temporary folder. Which files enter the key, and which bytes a copy holds, belong to the unit of the source copy.
 */
export function test_a_watch_follows_the_folders_that_a_plugin_is_built_from(): void {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-plugin-folders-");

  const source = path.join(root, "source");
  for (const file of [
    ".git/objects/data",
    ".ttsc/cache/data",
    "driver/driver.go",
    "driver/testdata/data.txt",
    "go.mod",
    "lib/data.js",
    "node_modules/dependency/value.go",
    "notes~/kept.txt",
    "src/nested/node_modules/deep/value.go",
  ]) {
    const location = path.join(source, file);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, file);
  }
  fs.mkdirSync(path.join(source, "empty"));
  const folders = [
    "",
    "driver",
    "driver/testdata",
    "empty",
    "lib",
    "notes~",
    "src",
    "src/nested",
  ];
  failures.row("the key", () => assert.deepEqual(keyed(source), folders));
  failures.row("the copy", () =>
    assert.deepEqual(copied(source, path.join(root, "copy")), folders),
  );
  failures.row("the watch", () => assert.deepEqual(followed(source), folders));

  const outside = path.join(root, "outside");
  fs.mkdirSync(path.join(outside, "deep"), { recursive: true });
  const link = path.join(source, "linked");
  fs.symlinkSync(
    outside,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  failures.row("the key at a link", () =>
    assert.throws(
      () => keyed(source),
      (error) =>
        error instanceof Error &&
        error.message.includes(`contains a link at ${link}.`),
    ),
  );
  failures.row("the copy at a link", () =>
    assert.deepEqual(copied(source, path.join(root, "again")), folders),
  );
  failures.row("the watch at a link", () =>
    assert.deepEqual(followed(source), folders),
  );

  const ttsc = path.join(TestProject.WORKSPACE_ROOT, "packages", "ttsc");
  failures.row("the watch of ttsc", () =>
    assert.deepEqual(
      [...new Set(followed(ttsc).map((folder) => folder.split("/", 1)[0]))],
      ["", "cmd", "driver", "internal", "utility"],
      "a watch of ttsc follows folders outside its Go module",
    ),
  );
  failures.row("the key and the watch of ttsc", () =>
    assert.deepEqual(
      followed(ttsc),
      keyed(ttsc),
      "a watch of ttsc and its key read other folders",
    ),
  );
  failures.throwIfFailed("the folders of a plugin differ");
}

/** The folders that the key of a plugin reads. */
function keyed(source: string): string[] {
  const visited: string[] = [];
  collectPluginSourceFiles(source, (directory) => visited.push(directory));
  return named(source, visited);
}

/** The folders that a build makes in its copy. */
function copied(source: string, copy: string): string[] {
  SourcePluginWorkspace.materialize(source, copy);
  return named(copy, [
    copy,
    ...fs
      .readdirSync(copy, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(entry.parentPath, entry.name)),
  ]);
}

/** The folders that a watch follows. */
function followed(source: string): string[] {
  return named(source, collectPluginSourceDirectories(source));
}

/** The folders relative to their root, with slashes, in sorted order. */
function named(root: string, folders: readonly string[]): string[] {
  return folders
    .map((folder) => path.relative(root, folder).split(path.sep).join("/"))
    .sort();
}
