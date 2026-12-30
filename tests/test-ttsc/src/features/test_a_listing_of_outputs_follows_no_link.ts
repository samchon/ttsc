import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../../packages/ttsc/src/compiler/internal/EmitOwnershipIndex";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the listing of a build's outputs holds the scripts below its
 * directory and nothing behind a link.
 *
 * A link inside the emit directory reaches the user's tree. A script listed
 * from there would count as written by the compiler, and the build would be
 * refused for an output that has no source.
 *
 * 1. Write scripts of every extension beside a map and a declaration, some in a
 *    folder.
 * 2. Link a folder of the user that holds a script.
 * 3. Require the scripts of the build alone, sorted and with slashes.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls EmitOwnershipIndex.listOutputs over real files and a real link.
 * @evidence contracts/testing.md#independent-expectations The list is written out by hand from the authored files.
 * @evidence contracts/testing.md#distinguishing-cases Four extensions of a script, a map, a declaration, a nested folder and a linked folder differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over files of its own; no compiler runs.
 */
export function test_a_listing_of_outputs_follows_no_link(): void {
  const base = TestProject.tmpdir("ttsc-output-listing-");
  TestProject.writeFiles(base, {
    "emit/main.js": "",
    "emit/main.js.map": "{}",
    "emit/main.d.ts": "",
    "emit/lib/esm.mjs": "",
    "emit/lib/cjs.cjs": "",
    "emit/view/page.jsx": "",
    "user/stray.js": "",
  });
  const emit = path.join(base, "emit");
  fs.symlinkSync(
    path.join(base, "user"),
    path.join(emit, "linked"),
    "junction",
  );
  assert.deepEqual(EmitOwnershipIndex.listOutputs(emit), [
    "lib/cjs.cjs",
    "lib/esm.mjs",
    "main.js",
    "view/page.jsx",
  ]);
}
