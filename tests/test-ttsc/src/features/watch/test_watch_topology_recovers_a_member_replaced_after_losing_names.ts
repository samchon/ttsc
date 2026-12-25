import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";
import { openGapWatch } from "../../internal/openGapWatch";

/**
 * Verifies lost names cannot hide a file replaced by a directory (#3165).
 *
 * 1. Report a source with a cutoff beyond every directory timestamp. Only the
 *    member probe can tell the topology that its name changed kind.
 * 2. Replace it before the probe or between the probe and the read. Deliver a
 *    gap and require one structural change in either case.
 *
 * @evidence contracts/testing.md#behavioral-verification The registered directory listener drives the topology through gap recovery and membership settlement.
 * @evidence contracts/testing.md#independent-expectations An empty directory removes the only member. No listing or content comparison can admit that directory as a source.
 * @evidence contracts/testing.md#distinguishing-cases The early replacement must avoid opening a known directory. The late replacement requires checking the result of the open.
 * @evidence contracts/testing.md#execution-ownership The unit owns both directories, all listeners, snapshot operations and compiler answers. No native subscription or compiler starts.
 */
export async function test_watch_topology_recovers_a_member_replaced_after_losing_names(): Promise<void> {
  for (const late of [false, true]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-gap-kind-"));
    const source = path.join(root, "a.ts");
    fs.writeFileSync(source, "export {};");
    const replace = (): void => {
      fs.unlinkSync(source);
      fs.mkdirSync(source);
    };
    let reads = 0;
    const watch = openGapWatch(root, {
      readAsync: (file) => {
        if (file === source) {
          ++reads;
          if (late) replace();
        }
        return WatchFileSnapshot.readAsync(file);
      },
    });
    try {
      await watch.start([source]);
      if (late) fs.appendFileSync(source, "\n");
      else replace();
      await watch.gap();
      assert.equal(reads, late ? 1 : 0, "opened a known directory");
      assert.deepEqual(watch.changes, [{ invalidate: true, kind: "compiler" }]);
      assert.equal(watch.listings, 0);
    } finally {
      watch.close();
    }
  }
}
