import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one config write reloads once although both watch lanes report it.
 *
 * A config that a plugin also declares as a project input is watched by the
 * compiler lane and the project-input lane. The macOS esbuild batch observed
 * the project-input notification arrive after the reload the compiler lane had
 * started, and the topology announced a second reload for the same bytes.
 *
 * 1. Declare the config as a project input under a reload directory.
 * 2. Write it and deliver the compiler lane, then the project-input lane.
 * 3. Write it again and deliver the lanes in the opposite order.
 * 4. Replace it with the same bytes and require the new owner to reload.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual source WatchTopology and directory adapter decide each delivery; every write produces exactly one config change, whichever lane reports it first, and a same-byte replacement still produces one.
 * @evidence contracts/testing.md#independent-expectations Authored config bytes and literal expected changes distinguish a duplicate reload from a missing one.
 * @evidence contracts/testing.md#distinguishing-cases Compiler-first, project-input-first and same-byte replacement deliveries separate suppressing a repeated file from suppressing a new owner or new bytes.
 * @evidence contracts/testing.md#execution-ownership Recorded subscriptions split by registration lane receive explicit deliveries; no compiler process or native watcher starts, and the native esbuild batch keeps physical delivery.
 */
export async function test_watch_topology_reports_one_reload_per_config_write_across_lanes(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-config-lanes-"),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const seed = path.join(root, "src", "seed.ts");
  const config = (strict: boolean) =>
    JSON.stringify({
      compilerOptions: { noEmit: true, strict },
      include: ["src"],
    });
  fs.mkdirSync(path.dirname(seed));
  fs.writeFileSync(tsconfig, config(false));
  fs.writeFileSync(seed, "export const seed = 1;\n");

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
    const compilerLane = watchers.slice();
    topology.setProjectInputs({
      root,
      files: [tsconfig],
      globs: [],
      reloadDirectories: [root],
      reloadFiles: [],
    });
    const projectInputLane = watchers.slice(compilerLane.length);
    await settleWatchEvents();
    assert.deepEqual(changes, []);
    const deliver = (
      lane: readonly IRecordedWatcher[],
      event = "change",
    ): void => {
      let delivered = 0;
      for (const watcher of lane) {
        if (!watcher.active) continue;
        const relative = path.relative(watcher.location, tsconfig);
        if (relative === "") watcher.listener(event, path.basename(tsconfig));
        else if (
          !relative.startsWith("..") &&
          !path.isAbsolute(relative) &&
          (watcher.recursive || path.dirname(relative) === ".")
        )
          watcher.listener(event, relative);
        else continue;
        delivered++;
      }
      assert.ok(delivered > 0, "the lane has no subscription for the config");
    };
    const reload = [{ kind: "config", path: tsconfig }];

    fs.writeFileSync(tsconfig, config(true));
    deliver(compilerLane);
    await settleWatchEvents();
    assert.deepEqual(changes.splice(0), reload, "compiler lane first");
    deliver(projectInputLane);
    await settleWatchEvents();
    assert.deepEqual(
      changes.splice(0),
      [],
      "the project-input lane repeated the compiler lane's reload",
    );

    fs.writeFileSync(tsconfig, config(false));
    deliver(projectInputLane);
    await settleWatchEvents();
    assert.deepEqual(changes.splice(0), reload, "project-input lane first");
    deliver(compilerLane);
    await settleWatchEvents();
    assert.deepEqual(
      changes.splice(0),
      [],
      "the compiler lane repeated the project-input lane's reload",
    );

    const replacement = path.join(root, "replacement.json");
    fs.writeFileSync(replacement, config(false));
    fs.renameSync(replacement, tsconfig);
    deliver(compilerLane, "rename");
    await settleWatchEvents();
    assert.deepEqual(
      changes.splice(0),
      reload,
      "a same-byte replacement is a new owner",
    );
  } finally {
    topology.close();
  }
  assert.ok(watchers.every((watcher) => !watcher.active));
}
