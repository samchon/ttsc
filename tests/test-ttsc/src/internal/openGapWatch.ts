import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../utils/src/RecordedWatchers";

/**
 * Record a topology over a test-owned source directory. The report cutoff
 * excludes ordinary timestamps. A test can supply directory entries with
 * unknown timestamps to exercise discovery alongside known member edits.
 */
export function openGapWatch(
  root: string,
  snapshots: Partial<
    NonNullable<ConstructorParameters<typeof WatchTopology>[7]>
  >,
) {
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, JSON.stringify({ include: ["*.ts"] }));
  const { watchers, openDirectoryWatch, openFileWatch } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  const questions: string[][] = [];
  const rewrites: string[] = [];
  let members: string[] = [];
  let listings = 0;
  const list = (): string[] => {
    ++listings;
    return members;
  };
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async (paths) => {
        questions.push([...paths]);
        return "same";
      },
      onRewrite: (change) => rewrites.push(change.path!),
      onTopologyChange: () => undefined,
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    list,
    undefined,
    { ...WatchFileSnapshot, ...snapshots },
    async () => list(),
    async () => ({ files: [], places: [] }),
  );
  const report = (files: string[]): void => {
    members = files;
    topology.refresh(false, files, undefined, Number.MAX_SAFE_INTEGER);
  };
  return {
    changes,
    questions,
    report,
    rewrites,
    watchers,
    get listings() {
      return listings;
    },
    async start(files: string[]) {
      report(files);
      await topology.whenIdle();
      listings = 0;
      assert.deepEqual(changes, []);
      assert.deepEqual(questions, []);
      assert.deepEqual(rewrites, []);
    },
    async gap() {
      const directory = watchers.find(
        (watcher) => watcher.active && watcher.location === root,
      );
      assert.ok(directory);
      directory.listener("rename", null);
      await topology.whenIdle();
    },
    close() {
      topology.close();
      assert.ok(watchers.every((watcher) => !watcher.active));
    },
  };
}
