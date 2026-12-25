import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies shutdown stops a scan recovering lost names (#3170).
 *
 * 1. Move the timestamps of eight files without changing their bytes. Require
 *    a rewrite for each while the topology stays open.
 * 2. Close inside the first metadata or content request. No later source may
 *    start that work and no read may announce a rewrite after shutdown.
 *
 * @evidence contracts/testing.md#behavioral-verification A recorded directory event starts real gap recovery. Both supplied readers take actual snapshots and close before returning their answers.
 * @evidence contracts/testing.md#independent-expectations Every source has identical content with a different modification time. Closing before an observation returns permits no report from that observation.
 * @evidence contracts/testing.md#distinguishing-cases Metadata and content each have their own work queue. The open control proves that every source needs a content comparison.
 * @evidence contracts/testing.md#execution-ownership The test owns the files, times, readers and watcher handles. It invokes no host, native subscription or compiler.
 */
export async function test_watch_topology_stops_gap_recovery_on_close(): Promise<void> {
  for (const [stop, expectedProbes, expectedReads] of [
    ["open", 8, 8],
    ["stat", 1, 0],
    ["read", 8, 1],
  ] as const) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-gap-end-"));
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(tsconfig, JSON.stringify({ include: ["*.ts"] }));
    const files = Array.from({ length: 8 }, (_, i) =>
      path.join(root, i + ".ts"),
    );
    for (const file of files) {
      fs.writeFileSync(file, "export {};");
      fs.utimesSync(file, 1000000000, 1000000000);
    }
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const rewrites: string[] = [];
    let probes = 0;
    let reads = 0;
    const topology: WatchTopology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => assert.fail(JSON.stringify(change)),
        onMembershipCandidates: async () => "same",
        onRewrite: (change) => rewrites.push(change.path!),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => files,
      undefined,
      {
        ...WatchFileSnapshot,
        statAsync: async (file) => {
          const stats = WatchFileSnapshot.stat(file);
          if (files.includes(file) && ++probes === 1 && stop === "stat")
            topology.close();
          return stats;
        },
        readAsync: async (file) => {
          const read = WatchFileSnapshot.read(file);
          if (files.includes(file) && ++reads === 1 && stop === "read")
            topology.close();
          return read;
        },
      },
      async () => files,
      async () => ({ files: [], places: [] }),
    );
    try {
      topology.refresh(false, files, undefined, Number.MAX_SAFE_INTEGER);
      await topology.whenIdle();
      const directory = recorder.watchers.find(
        (watcher) => watcher.active && watcher.location === root,
      );
      assert.ok(directory);
      for (const file of files) fs.utimesSync(file, 1100000000, 1100000000);
      directory.listener("rename", null);
      await topology.whenIdle();
      assert.equal(probes, expectedProbes, "late probes");
      assert.equal(reads, expectedReads, "late reads");
      assert.deepEqual(rewrites.sort(), stop === "open" ? files : []);
    } finally {
      topology.close();
    }
    assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  }
}
