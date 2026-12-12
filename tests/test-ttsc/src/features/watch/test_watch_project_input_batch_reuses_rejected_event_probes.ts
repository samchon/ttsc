import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies unrelated writes share project input probes only within a batch.
 *
 * 1. Deliver unrelated edits and require no probes in a missing input's directory.
 * 2. Repeat in another turn with fresh observations and the same declarations.
 * 3. Mix a tracked edit into the burst and check its delivery.
 * 4. Create missing ASCII and Unicode inputs and check both deliveries.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded directory notifications reach the topology's project input filters and its supplied native observation factory.
 * @evidence contracts/testing.md#independent-expectations Each poll needs fresh native observations but the same declaration spellings. The tracked edit and the later creation each change one named input.
 * @evidence contracts/testing.md#distinguishing-cases An unrelated file shares its basename with a reload input. A Unicode declaration needs conservative matching without forcing a probe of every other absent file. Both creations still notify.
 * @evidence contracts/testing.md#execution-ownership This watch unit uses temporary files with recorded subscriptions and no compiler.
 */
export async function test_watch_project_input_batch_reuses_rejected_event_probes(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-burst-"),
  );
  const data = path.join(root, "data.txt");
  fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
  const other = path.join(root, "other");
  fs.mkdirSync(other);
  const missing = path.join(other, "package.json");
  const unicode = path.join(root, "자료.txt");
  const config = path.join(root, "config", "a.ts");
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, "export {};");
  fs.writeFileSync(data, "before");
  const unrelated = ["a.ts", "b.ts", "c.ts"].map((name) =>
    path.join(root, name),
  );
  for (const file of unrelated) fs.writeFileSync(file, "");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  let observations = 0;
  const probes: string[] = [];
  const topology = new WatchTopology(
    {
      cwd: root,
      projectRoot: root,
      files: [],
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => assert.fail("unexpected reload"),
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [],
    (operations) => {
      ++observations;
      const observe = createCaseSensitivityObservations(operations);
      return (directory) => {
        probes.push(directory);
        return observe(directory);
      };
    },
  );
  try {
    let reads = 0;
    const files = [data, missing, unicode];
    topology.setProjectInputs({
      get files() {
        ++reads;
        return files;
      },
      reloadFiles: [config],
      globs: [],
      root,
    });
    await settleWatchEvents();
    observations = 0;
    probes.length = 0;
    const published = reads;
    for (const expected of [1, 2]) {
      for (const file of unrelated)
        deliverWatchEvent(recorder.watchers, file, "change");
      await settleWatchEvents();
      assert.equal(observations, expected);
      assert.equal(reads, published, "reuse the published declarations");
      assert.ok(!probes.includes(other), "no unrelated missing-file probe");
      assert.deepEqual(changes, []);
    }
    fs.writeFileSync(data, "after");
    for (const file of [...unrelated, data])
      deliverWatchEvent(recorder.watchers, file, "change");
    await settleWatchEvents();
    assert.deepEqual(changes, [{ kind: "project", path: data }]);
    for (const file of [missing, unicode]) {
      changes.length = 0;
      fs.writeFileSync(file, "{}");
      deliverWatchEvent(recorder.watchers, file, "change");
      await topology.whenIdle();
      assert.ok(changes.some((change) => change.path === file));
    }
  } finally {
    topology.close();
  }
}
