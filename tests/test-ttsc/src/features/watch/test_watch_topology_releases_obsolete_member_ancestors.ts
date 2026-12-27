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
import { collectWatchReferences } from "../../internal/collectWatchReferences";

/**
 * Verifies a membership change releases obsolete ancestor keys (#3527).
 *
 * 1. Announce a manifest above a member to build the index.
 * 2. Add a sibling source. The same directories still hold all members.
 * 3. Drop both sources and collect the previous map before any new event.
 *
 * @evidence contracts/testing.md#behavioral-verification A recorded manifest change exercises ancestor lookup. Weak references probe the published map and index while the same topology stays open.
 * @evidence contracts/testing.md#independent-expectations Only the last report removes the directory from membership. No pending work needs that directory or its members.
 * @evidence contracts/testing.md#distinguishing-cases An adjacent member preserves the index. Losing the whole directory expires it even if there is no next lookup.
 * @evidence contracts/testing.md#execution-ownership This unit supplies watch and membership operations over a temporary tree and collects in process.
 */
export async function test_watch_topology_releases_obsolete_member_ancestors(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-ancestors-"));
  const folder = path.join(root, "lib");
  const main = path.join(root, "main.ts");
  const one = path.join(folder, "one.ts");
  const two = path.join(folder, "two.ts");
  const manifest = path.join(folder, "package.json");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(folder);
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(one, "export {};");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    undefined,
    () => assert.fail("unexpected listing"),
    undefined,
    undefined,
    async () => assert.fail("unexpected background listing"),
    undefined,
    { platform: "linux", streams: () => true },
  );
  try {
    topology.refresh(false, [main, one], undefined, 1);
    await topology.whenIdle();
    fs.writeFileSync(manifest, "{}");
    deliverWatchEvent(recorder.watchers, manifest, "change");
    await topology.whenIdle();
    assert.deepEqual(changes, [
      { invalidate: true, kind: "compiler", path: manifest },
    ]);
    assert.ok(topology["memberAncestorKeys"]);
    const index = new WeakRef(topology["memberAncestorKeys"]);
    const members = new WeakRef(topology["files"]);
    fs.writeFileSync(two, "export {};");
    topology.refresh(false, [main, one, two]);
    await topology.whenIdle();
    assert.equal(topology["memberAncestorKeys"], index.deref());
    topology.refresh(false, [main]);
    await topology.whenIdle();
    await collectWatchReferences();
    assert.equal(members.deref(), undefined, "retained departed member map");
    assert.equal(index.deref(), undefined, "retained obsolete ancestor keys");
    assert.deepEqual(
      new Set(topology["files"].values()),
      new Set([main, tsconfig]),
    );
  } finally {
    topology.close();
  }
}
