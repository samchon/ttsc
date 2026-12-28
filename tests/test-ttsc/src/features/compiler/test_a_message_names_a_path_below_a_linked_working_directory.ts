import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { relativeToCwd } from "../../../../../packages/ttsc/src/launcher/internal/relativeToCwd";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a message names a path from the place a working directory leads to.
 *
 * 1. Reach one project by its own path and through a link beside it.
 * 2. Relate a file, a file that is gone and the project itself to both.
 * 3. Relate a file outside, whose way starts at the project and not the link.
 *
 * @evidence contracts/testing.md#behavioral-verification Real directories and a real link are related by the function that the output and removal messages call.
 * @evidence contracts/testing.md#independent-expectations Both spellings open one directory, so each answer is written once by hand and has to hold for both.
 * @evidence contracts/testing.md#distinguishing-cases The link lies at another depth than the project. A comparison of the spellings walks out of the link and back in. A removed output has no path of its own to resolve.
 * @evidence contracts/testing.md#execution-ownership This unit owns the fixture and the naming. The units of the commands own the messages around the name.
 */
export function test_a_message_names_a_path_below_a_linked_working_directory(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-named-path-"));
  const project = path.join(root, "work", "project");
  const link = path.join(root, "link");
  TestProject.writeFiles(root, {
    "work/project/lib/main.js": "",
    "work/other/index.js": "",
  });
  fs.symlinkSync(project, link, "junction");

  for (const cwd of [project, link]) {
    for (const base of [project, link]) {
      assert.equal(
        relativeToCwd(cwd, path.join(base, "lib", "main.js")),
        path.join("lib", "main.js"),
      );
      assert.equal(
        relativeToCwd(cwd, path.join(base, "gone", "main.js")),
        path.join("gone", "main.js"),
      );
      assert.equal(relativeToCwd(cwd, base), "");
    }
    assert.equal(
      relativeToCwd(cwd, path.join(root, "work", "other", "index.js")),
      path.join("..", "other", "index.js"),
    );
  }
}
