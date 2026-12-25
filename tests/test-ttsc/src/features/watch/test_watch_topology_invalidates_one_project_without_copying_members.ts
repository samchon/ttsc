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
 * Verifies a sole project needs no ownership search on its first edit (#3113).
 *
 * 1. Report two members of one project. Let registration settle before counting
 *    traversals of the report and its slices.
 * 2. Change each member. Require its notification without another traversal.
 * 3. Replace a member with an empty directory. Its absence alone requires a fresh
 *    program, even when the host reports no new members (#3112).
 *
 * @evidence contracts/testing.md#behavioral-verification Real topology decisions consume recorded directory events and an observable report.
 * @evidence contracts/testing.md#independent-expectations Each edit has one possible owner. Both changed files must reach the subscriber and neither requires a walk of the member list.
 * @evidence contracts/testing.md#distinguishing-cases The first edit can trigger a lazy ownership copy even when the second edit reuses it. Check both separately.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary files, report and recorded watchers. Both listing operations are supplied.
 */
export async function test_watch_topology_invalidates_one_project_without_copying_members(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-one-owner-"),
  );
  const config = path.join(root, "tsconfig.json");
  fs.writeFileSync(config, JSON.stringify({ include: ["*.ts"] }));
  let walks = 0;
  class Report extends Array<string> {
    override [Symbol.iterator]() {
      ++walks;
      return super[Symbol.iterator]();
    }
  }
  const files = [path.join(root, "a.ts"), path.join(root, "b.ts")];
  const report = new Report(...files);
  for (const file of files) fs.writeFileSync(file, "export const x = 1;\n");
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig: config },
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
    () => report,
    undefined,
    undefined,
    async () => report,
    async () => ({ files: [], places: [] }),
  );
  try {
    topology.refresh(false, report);
    await topology.whenIdle();
    for (const file of files) {
      changes.length = 0;
      walks = 0;
      fs.writeFileSync(file, "export const x = 2;\n");
      deliverWatchEvent(recorder.watchers, file, "change");
      await topology.whenIdle();
      assert.deepEqual(changes, [{ kind: "compiler", path: file }]);
      assert.equal(walks, 0, "searched the sole project for an owner");
    }
    changes.length = 0;
    const former = files[0]!;
    fs.unlinkSync(former);
    fs.mkdirSync(former);
    deliverWatchEvent(recorder.watchers, former, "rename");
    await topology.whenIdle();
    assert.deepEqual(
      changes,
      [{ invalidate: true, kind: "compiler" }],
      "a directory counted as a surviving file",
    );
  } finally {
    topology.close();
  }
}
