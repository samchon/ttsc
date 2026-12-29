import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the trackers of a generation ask once for the identity of a folder
 * that they all watch.
 *
 * Each delivery verifies all of them. A read for each tracker makes a delivery
 * of an unchanged project more expensive with every kind of input.
 *
 * 1. Open two trackers whose watch is the project folder.
 * 2. Verify both over one shared record, and count the reads.
 * 3. Verify again without a record, and assert a new read.
 *
 * @evidence contracts/testing.md#behavioral-verification createHostInputMutationTracker verifies its locations through a view that records each identity read.
 * @evidence contracts/testing.md#independent-expectations Both trackers were given the project as their folder, so one read answers for both.
 * @evidence contracts/testing.md#distinguishing-cases A shared record against none, which shows that the counter sees each read.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree with a supplied watch. No native watch runs.
 */
export async function test_trackers_of_one_folder_verify_it_by_one_read(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-shared-identity-"),
  );
  const input = path.join(root, "lib", "types.d.ts");
  TestProject.writeFiles(root, { "lib/types.d.ts": "export {};\n" });
  const reads: string[] = [];
  const open = (events: "all" | "rename") =>
    createHostInputMutationTracker(
      [input],
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        statBigInt: (location) => {
          reads.push(location);
          return DEFAULT_FILESYSTEM_OPERATIONS.statBigInt(location);
        },
        watch: () => ({ close: () => undefined }),
      },
      new Set([input]),
      events,
      root,
    );
  const trackers = [await open("all"), await open("rename")];
  reads.length = 0;
  const seen = new Map<string, string | undefined>();
  for (const tracker of trackers) tracker.verifyLocations!(seen);
  assert.deepEqual(reads.splice(0), [root], "one read for both");
  for (const tracker of trackers) tracker.verifyLocations!();
  assert.deepEqual(reads, [root, root], "one read for each without a record");
  assert.deepEqual(
    trackers.map((tracker) => tracker.failed),
    [false, false],
  );
}
