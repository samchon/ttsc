import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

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
    const tsconfig = path.join(root, "tsconfig.json");
    const source = path.join(root, "a.ts");
    fs.writeFileSync(tsconfig, JSON.stringify({ include: ["*.ts"] }));
    fs.writeFileSync(source, "export {};");
    const replace = (): void => {
      fs.unlinkSync(source);
      fs.mkdirSync(source);
    };
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    let reads = 0;
    let listings = 0;
    const list = (): string[] => {
      ++listings;
      return [source];
    };
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async () => "same",
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      {
        ...WatchFileSnapshot,
        readAsync: (file) => {
          if (file === source) {
            ++reads;
            if (late) replace();
          }
          return WatchFileSnapshot.readAsync(file);
        },
      },
      async () => list(),
      async () => ({ files: [], places: [] }),
    );
    try {
      topology.refresh(false, [source], undefined, Number.MAX_SAFE_INTEGER);
      await topology.whenIdle();
      const directory = recorder.watchers.find(
        (watcher) => watcher.active && watcher.location === root,
      );
      assert.ok(directory);
      listings = 0;
      changes.length = 0;
      if (late) fs.appendFileSync(source, "\n");
      else replace();
      directory.listener("rename", null);
      await topology.whenIdle();
      assert.equal(reads, late ? 1 : 0, "opened a known directory");
      assert.deepEqual(changes, [{ invalidate: true, kind: "compiler" }]);
      assert.equal(listings, 0);
    } finally {
      topology.close();
    }
  }
}
