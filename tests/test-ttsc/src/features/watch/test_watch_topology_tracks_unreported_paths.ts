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
 * Verifies an unchecked reference outside the project stays watched (#3558).
 *
 * 1. Skip declaration checks and report no diagnostic or lookup location.
 * 2. Repeat the report and create the referenced file outside the project.
 * 3. Deliver the recorded event and require exactly one invalidation.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology establishes subscriptions before the file appears and receives its rename.
 * @evidence contracts/testing.md#independent-expectations A path directive names the exact file even when skipLibCheck hides its missing-file diagnostic.
 * @evidence contracts/testing.md#distinguishing-cases Empty compiler answers leave only the directive to cover the outside path. A repeat must reuse that answer.
 * @evidence contracts/testing.md#execution-ownership The unit supplies recorded watchers and compiler answers. The topology closes in finally.
 */
export async function test_watch_topology_tracks_unreported_paths(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.createProject({
      "app/tsconfig.json": JSON.stringify({
        compilerOptions: { skipLibCheck: true, strict: true, types: [] },
        files: ["main.d.ts"],
      }),
      "app/main.d.ts": '/// <reference path="../shared/globals.d.ts" />',
      "shared/other.ts": "export {};",
    }),
  );
  const root = path.join(base, "app");
  const target = path.join(base, "shared", "globals.d.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  let requests = 0;
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(location, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
      onUnresolvedLookups: async () => {
        ++requests;
        return { files: [], lines: [] };
      },
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [path.join(root, "main.d.ts")],
  );
  try {
    topology.refresh(false);
    for (let i = 0; i < 2; ++i) {
      topology.followUnresolvedImports("");
      await topology.whenIdle();
    }
    assert.equal(requests, 1, "skipLibCheck lost the outside reference");
    assert.deepEqual(changes, []);
    fs.writeFileSync(target, "export {};");
    deliverWatchEvent(recorder.watchers, target, "rename");
    await topology.whenIdle();
    assert.deepEqual(changes, [
      { invalidate: true, kind: "compiler", path: target },
    ]);
  } finally {
    topology.close();
  }
}
