import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { findNearestGoMod } from "../../../../../packages/ttsc/src/compiler/internal/findNearestGoMod";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the search for a Go module stops at its depth and at the root.
 *
 * A plugin's module lies near its sources. A search without an end would take a
 * module far above the project, or never return where there is none.
 *
 * 1. Search from the third directory below a module, with and without the depth
 *    that reaches it.
 * 2. Pass a directory that only bears the name of a module file.
 * 3. Search from the root of the filesystem, which has no parent.
 *
 * @evidence contracts/testing.md#behavioral-verification The production search walks real directories.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes how many steps lie between the start and each module.
 * @evidence contracts/testing.md#distinguishing-cases One step less finds nothing. A nearer module file wins, and a directory of its name does not.
 * @evidence contracts/testing.md#execution-ownership In-process calls over an owned temporary tree.
 */
export function test_nearest_go_module_search_ends_at_its_depth(): void {
  const root = TestProject.createProject({
    "go.mod": "module outer\n",
    "a/go.mod/keep.txt": "",
    "a/b/c/keep.txt": "",
  });
  const start = path.join(root, "a", "b", "c");
  assert.equal(findNearestGoMod(start, 2), null);
  assert.equal(findNearestGoMod(start, 3), path.join(root, "go.mod"));

  const nearer = path.join(root, "a", "b", "go.mod");
  fs.writeFileSync(nearer, "module inner\n");
  assert.equal(findNearestGoMod(start, 3), nearer);
  assert.equal(findNearestGoMod(path.dirname(nearer), 0), nearer);

  assert.equal(findNearestGoMod(path.parse(root).root, 8), null);
}
