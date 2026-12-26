import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a readmitted config can return to previously announced bytes.
 *
 * Withdrawing a reload file lets its contents change without a project event.
 * The next publication reads those new contents, so the old announcement cannot
 * identify the next write even when the physical owner stays put.
 *
 * 1. Write a project-only file, withdraw it and change it before publication.
 * 2. Deliver a stale event, then restore the earlier bytes in place.
 * 3. Repeat with a compiler announcement awaiting its project delivery.
 * 4. Deliver a late compiler event before or after a new project baseline.
 *
 * @evidence contracts/testing.md#behavioral-verification The source topology consumes actual file writes, changed declarations and named deliveries through the directory adapter.
 * @evidence contracts/testing.md#independent-expectations Literal config changes name the authored files, and empty arrays require silence for stale or duplicate notifications.
 * @evidence contracts/testing.md#distinguishing-cases Project-only and shared files return to identical bytes across a new baseline, with either lane first. Repeated events, a rewrite and a late compiler duplicate after withdrawal stay quiet.
 * @evidence contracts/testing.md#execution-ownership Recorded registrations separate compiler and project delivery without native watchers or a compiler process. The topology closes all handles.
 */
export async function test_watch_topology_retires_config_announcements(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-readmission-"),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const plugin = path.join(root, "lint.config.json");
  const seed = path.join(root, "src", "seed.ts");
  const initial = JSON.stringify({ include: ["src"] });
  const edited = JSON.stringify({
    compilerOptions: { strict: true },
    include: ["src"],
  });
  fs.mkdirSync(path.dirname(seed));
  fs.writeFileSync(seed, "export const seed = 1;\n");
  fs.writeFileSync(tsconfig, initial);
  fs.writeFileSync(plugin, initial);

  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        throw new Error("unexpected compiler refresh");
      },
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => [seed],
  );
  try {
    topology.refresh(false);
    const compiler = watchers.slice();
    const project = () => watchers.slice(compiler.length);
    const publish = async (files: string[]): Promise<void> => {
      topology.setProjectInputs({ root, files, globs: [], reloadFiles: files });
      await topology.whenIdle();
      assert.deepEqual(changes, []);
    };
    await publish([plugin, tsconfig]);
    for (const file of [plugin, tsconfig]) {
      const reload = [{ kind: "config", path: file }];
      fs.writeFileSync(file, edited);
      const first = file === plugin ? project() : compiler;
      deliverWatchEvent(first, file, "change");
      await topology.whenIdle();
      assert.deepEqual(changes.splice(0), reload);
      deliverWatchEvent(first, file, "change");
      await topology.whenIdle();
      assert.deepEqual(changes, [], "a repeated event duplicated a reload");

      await publish([]);
      fs.writeFileSync(file, initial + "\n");
      await publish([plugin, tsconfig]);
      deliverWatchEvent(project(), file, "change");
      await topology.whenIdle();
      assert.deepEqual(changes, [], "a stale event reloaded the new baseline");

      fs.writeFileSync(file, edited);
      deliverWatchEvent(project(), file, "change");
      await topology.whenIdle();
      assert.deepEqual(
        changes.splice(0),
        reload,
        "a past announcement hid the new config write",
      );
    }

    fs.writeFileSync(tsconfig, initial);
    deliverWatchEvent(project(), tsconfig, "change");
    await topology.whenIdle();
    assert.deepEqual(changes.splice(0), [{ kind: "config", path: tsconfig }]);
    await publish([]);
    deliverWatchEvent(compiler, tsconfig, "change");
    await topology.whenIdle();
    assert.deepEqual(changes, [], "a late compiler event repeated the reload");

    await publish([tsconfig]);
    fs.writeFileSync(tsconfig, edited);
    deliverWatchEvent(project(), tsconfig, "change");
    await topology.whenIdle();
    assert.deepEqual(changes.splice(0), [{ kind: "config", path: tsconfig }]);
    await publish([]);
    fs.writeFileSync(tsconfig, initial + "\n");
    await publish([tsconfig]);
    fs.writeFileSync(tsconfig, edited);
    deliverWatchEvent(compiler, tsconfig, "change");
    await topology.whenIdle();
    assert.deepEqual(
      changes.splice(0),
      [{ kind: "config", path: tsconfig }],
      "a previous project announcement hid a later compiler change",
    );
    deliverWatchEvent(project(), tsconfig, "change");
    await topology.whenIdle();
    fs.writeFileSync(tsconfig, edited);
    topology.refresh(false);
    deliverWatchEvent(watchers, tsconfig, "change");
    await topology.whenIdle();
    assert.deepEqual(changes, [], "the same bytes reloaded after refresh");
  } finally {
    topology.close();
  }
  assert.ok(watchers.every((watcher) => !watcher.active));
}
