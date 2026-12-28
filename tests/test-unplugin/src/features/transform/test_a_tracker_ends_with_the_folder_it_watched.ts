import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a tracker proves nothing any more once another folder stands at the
 * place that it watches.
 *
 * A native watch stays with the folder that was moved away. Its silence says
 * nothing about the files at the old name, and the generation would be served
 * after their edit.
 *
 * 1. Track a file, and assert the tracker holds while its folder stays.
 * 2. Move the folder away and create a new one with its name.
 *
 * @evidence contracts/testing.md#behavioral-verification createHostInputMutationTracker verifies its locations against real folders.
 * @evidence contracts/testing.md#independent-expectations The test replaced the folder, so its watch belongs to another one, although the name and the input are equal.
 * @evidence contracts/testing.md#distinguishing-cases The same question before and after the replacement.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree with a supplied watch. No native watch runs.
 */
export async function test_a_tracker_ends_with_the_folder_it_watched(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-replaced-folder-"),
  );
  const folder = path.join(root, "lib");
  const input = path.join(folder, "types.d.ts");
  TestProject.writeFiles(root, { "lib/types.d.ts": "export {};\n" });
  const tracker = await createHostInputMutationTracker(
    [input],
    {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      watch: () => ({ close: () => undefined }),
    },
    new Set([input]),
  );
  tracker.verifyLocations!();
  assert.equal(tracker.failed, false, "the folder is the watched one");
  await TestProject.rename(folder, path.join(root, "lib-old"));
  fs.mkdirSync(folder);
  tracker.verifyLocations!();
  assert.equal(tracker.failed, true, "another folder has its name");
}
