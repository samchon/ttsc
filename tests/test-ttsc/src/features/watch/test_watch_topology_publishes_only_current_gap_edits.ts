import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { deliverWatchEvent } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { openGapWatch } from "../../internal/openGapWatch";

/**
 * Verifies recovered edits still belong to the current report when a gap
 * scan finishes (#3171).
 *
 * 1. Edit two files. Let one observation finish while the other yields.
 * 2. Remove the first member or deliver a named event with the same or newer
 *    bytes before the second observation returns.
 * 3. Require one report per remaining edit and silence on the next gap.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded events drive the real scanner. The second read yields to a report or an event through the public watch boundary.
 * @evidence contracts/testing.md#independent-expectations The remaining members and authored writes define exactly which paths changed. Every saved file is already observed by the next scan.
 * @evidence contracts/testing.md#distinguishing-cases An early snapshot commit hides the same edit from a named event. A newer edit can cause two reports. A retired member needs none.
 * @evidence contracts/testing.md#execution-ownership Only the unit owns the files, listing and recorded subscriptions. Event loop turns order the readers without a timeout.
 */
export async function test_watch_topology_publishes_only_current_gap_edits(): Promise<void> {
  for (const action of ["remove", "same", "newer"]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-gap-race-"));
    const a = path.join(root, "a.ts");
    const b = path.join(root, "b.ts");
    let files = [a, b];
    for (const file of files) fs.writeFileSync(file, "export {};");
    let finished = false;
    let joined = false;
    const watch = openGapWatch(root, {
      statAsync: async (file) => WatchFileSnapshot.stat(file),
      readAsync: async (file) => {
        const read = WatchFileSnapshot.read(file);
        if (file === a) finished = true;
        if (file === b && !joined) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.ok(finished);
          joined = true;
          if (action === "remove") {
            files = [b];
            watch.report(files);
          } else {
            if (action === "newer") fs.appendFileSync(a, "// newer\n");
            deliverWatchEvent(watch.watchers, a, "change");
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        }
        return read;
      },
    });
    try {
      await watch.start(files);
      for (const file of files) fs.appendFileSync(file, "// edited\n");
      await watch.gap();
      assert.ok(joined);
      assert.deepEqual(
        watch.changes,
        files.map((file) => ({ kind: "compiler", path: file })),
        "obsolete gap result: " + action,
      );
      watch.changes.length = 0;
      await watch.gap();
      assert.deepEqual(watch.changes, []);
    } finally {
      watch.close();
    }
  }
}
