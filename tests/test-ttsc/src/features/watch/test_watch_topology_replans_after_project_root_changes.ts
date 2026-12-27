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
 * Verifies that recursive coverage follows the project root (#3364).
 *
 * 1. Publish the same workspace manifest from two project roots and back.
 * 2. Compare fresh registrations and check that republication reuses them.
 * 3. Retarget a linked project during handoff and edit the manifest.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology receives snapshots and a recorded event. The case inspects active coverage and reload delivery.
 * @evidence contracts/testing.md#independent-expectations The workspace can observe itself recursively. A strict ancestor of the project can observe only its immediate entries. Fresh and reused topologies must obey both rules.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged declaration crosses the ceiling in both directions. Handoff changes only the physical root while a recursive registration is already active.
 * @evidence contracts/testing.md#execution-ownership This unit owns the workspace, supplies membership and records registrations without a compiler or native watcher.
 */
export async function test_watch_topology_replans_after_project_root_changes(): Promise<void> {
  const base = TestProject.physicalPath(TestProject.tmpdir("watch-root-"));
  const workspace = path.join(base, "workspace");
  const project = path.join(workspace, "project");
  const manifest = path.join(workspace, "package.json");
  const source = path.join(project, "main.ts");
  const tsconfig = path.join(project, "tsconfig.json");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(manifest, "{}");
  fs.writeFileSync(source, "export {};");
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  const open = () => {
    const observed = recordWatchers(watchDirectoryThroughFsWatch);
    const unavailable: string[] = [];
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      { cwd: project, files: [source], projectRoot: project, tsconfig },
      {
        onError: (_, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onProjectInputWatchUnavailable: (roots) => unavailable.push(...roots),
        onTopologyChange: () => assert.fail("unexpected membership change"),
      },
      observed.openDirectoryWatch,
      observed.openFileWatch,
      fs.readdirSync,
      () => [source],
    );
    return {
      changes,
      topology,
      watchers: observed.watchers,
      publish: (root: string) =>
        topology.setProjectInputs({
          root,
          files: [],
          globs: [],
          reloadFiles: [manifest],
        }),
      coverage: async () => {
        await Promise.resolve();
        await topology.whenIdle();
        assert.deepEqual(
          unavailable,
          [],
          "changing the root lost workspace coverage",
        );
        return observed.watchers
          .filter((watch) => watch.active && watch.location === workspace)
          .map((watch) => watch.recursive);
      },
    };
  };
  const warm = open();
  const linked = open();
  try {
    for (const root of [workspace, project, workspace]) {
      const cold = open();
      try {
        cold.publish(root);
        warm.publish(root);
        const expected = [root === workspace];
        assert.deepEqual(await cold.coverage(), expected);
        assert.deepEqual(await warm.coverage(), expected);
        const count = warm.watchers.length;
        warm.publish(root);
        assert.deepEqual(await warm.coverage(), expected);
        assert.equal(warm.watchers.length, count);
      } finally {
        cold.topology.close();
      }
    }

    const alias = path.join(base, "alias");
    fs.symlinkSync(workspace, alias, "junction");
    linked.publish(alias);
    if (process.platform === "win32") fs.rmdirSync(alias);
    else fs.unlinkSync(alias);
    fs.symlinkSync(project, alias, "junction");
    assert.deepEqual(await linked.coverage(), [false]);
    fs.writeFileSync(manifest, '{"name":"changed"}');
    deliverWatchEvent(linked.watchers, manifest, "change");
    await linked.topology.whenIdle();
    assert.ok(
      linked.changes.some(
        (change) => change.kind === "config" && change.path === manifest,
      ),
    );
  } finally {
    warm.topology.close();
    linked.topology.close();
  }
}
