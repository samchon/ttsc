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
 * Verifies membership after the last alias leaves a declaration (#3203).
 *
 * 1. Publish two names for one JSON input under a recorded recursive watch.
 * 2. Withdraw the alias before removal or while an edit awaits delivery.
 * 3. Deliver the event and require program invalidation only for removal.
 *
 * @evidence contracts/testing.md#behavioral-verification Publication and a recorded directory event drive the real project input classifier.
 * @evidence contracts/testing.md#independent-expectations Deletion changes JSON membership while a content edit preserves it. Each must send one project change.
 * @evidence contracts/testing.md#distinguishing-cases A stale alias hides departure. Replacing the fingerprint during republication hides the pending edit.
 * @evidence contracts/testing.md#execution-ownership Each case owns its directory and injected watchers. No compiler or native watcher runs.
 */
export async function test_project_input_alias_retirement_preserves_invalidation(): Promise<void> {
  for (const remove of [true, false]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-owner-"));
    const input = path.join(root, "data", "settings.json");
    const alias = path.join(root, "alias");
    TestProject.writeFiles(root, {
      "data/settings.json": "{}",
      "tsconfig.json": "{}",
    });
    fs.symlinkSync(
      path.dirname(input),
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const changes: WatchInputChange[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
      },
      {
        onError: (_, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async () => "moved",
        onTopologyChange: () => assert.fail("unexpected topology change"),
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
    );
    try {
      const snapshot = { files: [input], globs: [], root };
      topology.setProjectInputs({
        ...snapshot,
        declared: { files: [path.join(alias, "settings.json")], globs: [] },
      });
      await topology.whenIdle();
      await Promise.resolve();
      if (!remove) fs.writeFileSync(input, '{"edited":true}');
      topology.setProjectInputs(snapshot);
      assert.equal(changes.length, 0);
      if (remove) fs.unlinkSync(input);
      deliverWatchEvent(recorder.watchers, input, remove ? "rename" : "change");
      await topology.whenIdle();
      if (remove)
        assert.equal(changes[0]?.invalidate, true, "alias hid JSON removal");
      assert.deepEqual(changes, [
        {
          kind: "project",
          path: input,
          ...(remove ? { invalidate: true } : {}),
        },
      ]);
    } finally {
      topology.close();
    }
  }
}
