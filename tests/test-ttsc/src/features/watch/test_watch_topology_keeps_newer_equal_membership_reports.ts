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
 * Verifies a later report can supersede a background listing even when
 * the compiler reports exactly the previous members (#3177).
 *
 * 1. A transient file starts a listing. Remove it before the listing ends.
 * 2. Publish the same membership again from a newer or older read.
 * 3. Finish the obsolete listing with a stale file or error. Only an older
 *    read needs another listing. Neither result reaches the caller.
 *
 * @evidence contracts/testing.md#behavioral-verification The public refresh receives a second report while a recorded rename is awaiting a background listing.
 * @evidence contracts/testing.md#independent-expectations The only permanent source is main.ts. A read after the event answers it. An earlier read leaves the membership question open.
 * @evidence contracts/testing.md#distinguishing-cases Array identity cannot distinguish these reports. Accepting the obsolete listing publishes a removed file or an obsolete error.
 * @evidence contracts/testing.md#execution-ownership The test owns the recorded watchers, listing operation and temporary project. Logical read bounds order the reports without waiting for the clock.
 */
export async function test_watch_topology_keeps_newer_equal_membership_reports(): Promise<void> {
  for (const newer of [true, false]) {
    for (const failure of [true, false]) {
      const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-report-"));
      const tsconfig = path.join(root, "tsconfig.json");
      const main = path.join(root, "main.ts");
      const extra = path.join(root, "transient.ts");
      fs.writeFileSync(tsconfig, JSON.stringify({ include: ["*.ts"] }));
      fs.writeFileSync(main, "export {};");
      const recorder = recordWatchers(watchDirectoryThroughFsWatch);
      const changes: WatchInputChange[] = [];
      const errors: unknown[] = [];
      let listings = 0;
      const topology: WatchTopology = new WatchTopology(
        { cwd: root, files: [], projectRoot: root, tsconfig },
        {
          onError: (_location, error) => errors.push(error),
          onInputChange: (change) => changes.push(change),
          onMembershipCandidates: async () => "unknown",
          onTopologyChange: () => assert.fail("unexpected topology change"),
        },
        recorder.openDirectoryWatch,
        recorder.openFileWatch,
        fs.readdirSync,
        () => [main],
        undefined,
        undefined,
        async () => {
          if (++listings > 1) return [main];
          fs.rmSync(extra);
          topology.refresh(
            true,
            [main],
            undefined,
            newer ? Number.MAX_SAFE_INTEGER : 1,
          );
          if (failure) throw new Error("obsolete listing");
          return [main, extra];
        },
        async () => ({ files: [], places: [] }),
      );
      try {
        topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
        await topology.whenIdle();
        assert.equal(listings, 0);
        fs.writeFileSync(extra, "export {};");
        deliverWatchEvent(recorder.watchers, extra, "rename");
        await topology.whenIdle();
        assert.deepEqual(errors, [], "accepted an obsolete listing error");
        assert.deepEqual(changes, [], "published a retired source");
        assert.equal(listings, newer ? 1 : 2);
      } finally {
        topology.close();
        assert.ok(recorder.watchers.every((watcher) => !watcher.active));
      }
    }
  }
}
