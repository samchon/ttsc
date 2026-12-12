import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
 * Verifies the first compiler report cannot consume a pending project edit.
 *
 * 1. Register a shared source and an independent data file before the build.
 * 2. Change either file and report the source before delivering the event.
 * 3. Require one notification across the report and two event deliveries.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology accepts a build report while a recorded project watcher holds a file edit.
 * @evidence contracts/testing.md#independent-expectations The report names only the source. A data edit needs a later callback. A source edit reported immediately must not repeat.
 * @evidence contracts/testing.md#distinguishing-cases A data edit waits for its event. A shared source edit reaches the first report as data or a selection reload. Repeated deliveries stay quiet.
 * @evidence contracts/testing.md#execution-ownership The watch unit runner calls the topology with recorded subscriptions and supplied compiler membership.
 */
export async function test_watch_first_report_preserves_pending_project_edits(): Promise<void> {
  for (const edit of ["data", "source", "reload"]) {
    const editSource = edit !== "data";
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-first-report-"),
    );
    const source = path.join(root, "main.ts");
    const data = path.join(root, "input.txt");
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(source, "export {};");
    fs.writeFileSync(data, "before");
    fs.writeFileSync(tsconfig, JSON.stringify({ files: ["main.ts"] }));
    const changes: WatchInputChange[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: root, projectRoot: root, files: [], tsconfig },
      {
        onError: (_, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => assert.fail("unexpected selection change"),
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => [source],
    );
    try {
      topology.refresh(false, undefined, "reportFollows");
      await settleWatchEvents();
      topology.setProjectInputs({
        root,
        files: [source, data],
        globs: [],
        reloadFiles: edit === "reload" ? [source] : [],
      });
      await settleWatchEvents();
      const file = editSource ? source : data;
      fs.writeFileSync(file, "after");
      // Place the read on either side of the source timestamp slack.
      topology.refresh(
        true,
        [source],
        undefined,
        Date.now() + (editSource ? -5000 : 5000),
      );
      await settleWatchEvents();
      const expected = [
        { kind: edit === "reload" ? "config" : "project", path: file },
      ];
      assert.deepEqual(changes, editSource ? expected : []);
      for (let delivery = 0; delivery < 2; delivery++) {
        deliverWatchEvent(recorder.watchers, file, "change");
        await settleWatchEvents();
        assert.deepEqual(changes, expected);
      }
    } finally {
      topology.close();
    }
  }
}
