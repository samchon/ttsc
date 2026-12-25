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
 * Verifies a new member's creation and content notifications require one
 * build while a later edit still needs another.
 *
 * 1. Deliver creation and content in separate batches for a new source.
 * 2. Report the source after a build that began before or after notification.
 * 3. Change the file without another delivery before applying the report.
 *
 * @evidence contracts/testing.md#behavioral-verification Counts membership invalidations and ordinary edits at the topology callbacks.
 * @evidence contracts/testing.md#independent-expectations A supplied membership answer admits one new source. Its initial bytes predate the later build while the replacement differs in size.
 * @evidence contracts/testing.md#distinguishing-cases Early, concurrent and undelivered edits differ independently of the filesystem tolerance.
 * @evidence contracts/testing.md#execution-ownership Recorded subscriptions and supplied compiler answers run in process over an owned directory.
 */
export async function test_watch_topology_distinguishes_creation_from_a_later_edit(): Promise<void> {
  for (const platform of ["linux", "win32"] as const) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-add-"));
    const main = path.join(root, "src", "main.ts");
    TestProject.writeFiles(root, {
      "src/main.ts": "export {};",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { noEmit: true },
        include: ["src"],
      }),
    });
    const members = [main];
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
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async () => "moved",
        onTopologyChange: () => assert.fail("unexpected topology change"),
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members.slice(),
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => true },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      const since = Date.now() - 5000;
      for (const phase of ["during", "undelivered", "before"]) {
        const file = path.join(root, "src", phase + ".ts");
        fs.writeFileSync(file, "export {};");
        // Put the file clock just inside the simulated build's tolerance.
        const tick = new Date(Date.now() + 60000);
        fs.utimesSync(file, tick, tick);
        changes.length = 0;
        deliverWatchEvent(recorder.watchers, file, "rename");
        await topology.whenIdle();
        deliverWatchEvent(recorder.watchers, file, "change");
        await topology.whenIdle();
        assert.deepEqual(changes, [
          { kind: "compiler", path: file, invalidate: true },
        ]);
        changes.length = 0;
        members.push(file);
        if (phase === "undelivered") {
          fs.appendFileSync(file, "\nexport const edited = 1;");
          fs.utimesSync(file, tick, tick);
        }
        const start = phase === "during" ? since : tick.getTime() + 1;
        topology.refresh(true, members.slice(), undefined, since, start);
        await topology.whenIdle();
        assert.deepEqual(
          changes,
          phase === "before" ? [] : [{ kind: "compiler", path: file }],
          `creation timing ${platform} ${phase}`,
        );
      }
    } finally {
      topology.close();
    }
  }
}
