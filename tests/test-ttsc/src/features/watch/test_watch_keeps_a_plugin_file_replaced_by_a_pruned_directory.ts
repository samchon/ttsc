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
 * Verifies plugin file removal through a single directory event (#3192).
 *
 * 1. Replace a selected file with an excluded directory in one delivery.
 * 2. Repeat the directory event, restore the file and replace it again.
 * 3. Select the excluded subtree as a root and edit its own source.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded subscriptions pass the replacement to the real watcher and compare reported changes and listing counts.
 * @evidence contracts/testing.md#independent-expectations The plugin reads a regular file called node_modules. A directory of that name contributes nothing until selected as a root.
 * @evidence contracts/testing.md#distinguishing-cases Looking at just the current kind hides the removal. Always scanning the directory costs a second listing. Pruning an explicit root misses its child.
 * @evidence contracts/testing.md#execution-ownership The test owns a project, plugin tree, listing operation and recorded subscriptions. No plugin or compiler runs.
 */
export async function test_watch_keeps_a_plugin_file_replaced_by_a_pruned_directory(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-prune-"));
  const cwd = path.join(root, "app");
  const plugin = path.join(root, "plugin");
  const file = path.join(plugin, "node_modules");
  const source = path.join(cwd, "main.ts");
  const tsconfig = path.join(cwd, "tsconfig.json");
  fs.mkdirSync(cwd);
  fs.mkdirSync(plugin);
  fs.writeFileSync(tsconfig, "{}");
  fs.writeFileSync(source, "export {};\n");
  fs.writeFileSync(file, "plugin input");
  let listings = 0;
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd, files: [source], projectRoot: cwd, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    ((directory: fs.PathLike, ...args: unknown[]) => {
      if (directory === plugin) ++listings;
      return Reflect.apply(fs.readdirSync, undefined, [directory, ...args]);
    }) as typeof fs.readdirSync,
    () => [source],
  );
  const notify = async (entry: string, event: string) => {
    changes.length = 0;
    listings = 0;
    deliverWatchEvent(recorder.watchers, entry, event);
    await topology.whenIdle();
    return [...changes];
  };
  try {
    topology.refresh(false);
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    const expected = [{ kind: "plugin", path: file }];
    for (const event of ["rename", "change"]) {
      fs.unlinkSync(file);
      fs.mkdirSync(file);
      assert.deepEqual(
        await notify(file, event),
        expected,
        "a pruned directory hid the removal of a plugin file",
      );
      assert.deepEqual(await notify(file, "change"), []);
      assert.equal(listings, 0, "a repeated pruned event walked the module");
      if (event === "rename") {
        fs.rmdirSync(file);
        fs.writeFileSync(file, "restored");
        assert.deepEqual(await notify(file, "rename"), expected);
      }
    }
    const child = path.join(file, "main.go");
    fs.writeFileSync(child, "package main\n");
    topology.setExtraInputs([plugin, file]);
    await topology.whenIdle();
    fs.appendFileSync(child, "// edit\n");
    assert.deepEqual(await notify(child, "change"), [
      { kind: "plugin", path: child },
    ]);
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
