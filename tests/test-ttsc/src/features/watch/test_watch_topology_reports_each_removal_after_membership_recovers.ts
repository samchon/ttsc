import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a restored member can announce another removal (#3525).
 *
 * 1. Repeat a removal event before recovery. Discard a background listing.
 * 2. Restore it silently and publish a report or an independent listing.
 * 3. Remove it again and require one more invalidation.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded renames reach WatchTopology. Check both published membership and the notifications after each decision.
 * @evidence contracts/testing.md#independent-expectations Only main.ts belongs to the project. Its removal needs one build until a new observation finds it present again.
 * @evidence contracts/testing.md#distinguishing-cases A plugin publication reuses the last observation and supersedes an outstanding listing. Neither answers a removal. A report, withdrawal or omission can supply a fresh answer.
 * @evidence contracts/testing.md#execution-ownership This unit supplies both listing operations and the host answer over temporary files. No native subscription or compiler starts.
 */
export async function test_watch_topology_reports_each_removal_after_membership_recovers(): Promise<void> {
  const base = TestProject.physicalPath(TestProject.tmpdir("ttsc-removal-"));
  const root = path.join(base, "app");
  const plugin = path.join(base, "plugin");
  const main = path.join(root, "main.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(root);
  fs.mkdirSync(plugin);
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  const restore = () => fs.writeFileSync(main, "export {};");
  restore();
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  const errors: unknown[] = [];
  let listings = 0;
  let discarded = 0;
  const topology: WatchTopology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_, error) => errors.push(error),
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => "unknown",
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    undefined,
    () => {
      ++listings;
      assert.ok(fs.existsSync(main));
      return [main];
    },
    undefined,
    undefined,
    async () => {
      ++discarded;
      topology.setExtraInputs([plugin]);
      return [];
    },
    undefined,
    { platform: "linux", streams: () => true },
  );
  const check = async (count: number) => {
    await topology.whenIdle();
    assert.deepEqual(errors, []);
    assert.deepEqual(
      new Set(topology["files"].values()),
      new Set([main, tsconfig]),
    );
    assert.equal(changes.length, count, "missed or duplicated a removal");
    for (const change of changes)
      assert.deepEqual(change, {
        invalidate: true,
        kind: "compiler",
        path: main,
      });
  };
  const rename = async (file: string, count: number) => {
    deliverWatchEvent(recorder.watchers, file, "rename");
    await check(count);
  };
  try {
    // A logical bound after the transient event prevents a listing retry.
    topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
    await check(0);
    fs.unlinkSync(main);
    await rename(main, 1);
    await rename(main, 1);
    await rename(path.join(root, "transient.ts"), 1);
    assert.equal(discarded, 1);
    await rename(main, 1);
    let count = 1;
    for (const report of [[main], [], undefined]) {
      restore();
      topology.refresh(true, report);
      await check(count);
      fs.unlinkSync(main);
      await rename(main, ++count);
      await rename(main, count);
    }
    assert.equal(listings, 2);
  } finally {
    topology.close();
  }
}
