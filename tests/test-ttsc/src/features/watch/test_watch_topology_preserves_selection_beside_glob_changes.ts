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
 * Verifies a glob event cannot hide a selection change beside it (#3394).
 *
 * 1. Add a data directory and a selection file before either event arrives.
 * 2. Deliver the two names in each order and repeat both after admission.
 * 3. Deliver a late data event or let compiler membership arrive first.
 * 4. Leave the selection unchanged or exclude its name from the counted set.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology reads authored directories on watcher delivery and compiler membership refresh.
 * @evidence contracts/testing.md#independent-expectations A counted sibling changes selection exactly once. The glob alone supplies data and needs no cold restart.
 * @evidence contracts/testing.md#distinguishing-cases Both orders, a stale name and a compiler handoff exercise independent ways to advance the same directory digest. A named subset needs no listing.
 * @evidence contracts/testing.md#execution-ownership This unit supplies compiler membership and subscriptions. No compiler, process or native watcher runs.
 */
export async function test_watch_topology_preserves_selection_beside_glob_changes(): Promise<void> {
  for (const scenario of [
    "data-first",
    "selection-first",
    "stale",
    "compiler",
    "pure",
    "counted",
    "excluded",
  ]) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-mixed-selection-"),
    );
    const data = path.join(root, "data");
    const member = path.join(data, "first.json");
    const selection = path.join(root, "selection.js");
    const main = path.join(root, "main.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(main, "export {};");
    fs.writeFileSync(tsconfig, JSON.stringify({ files: ["main.ts"] }));
    const addData = (): void => {
      fs.mkdirSync(data);
      fs.writeFileSync(member, "{}");
    };
    if (scenario === "stale") addData();
    const compiler = scenario === "compiler";
    let members = [main];
    const changes: WatchInputChange[] = [];
    let listings = 0;
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => {
          throw new Error("unexpected topology reload");
        },
        onMembershipCandidates: compiler
          ? undefined
          : async () => "same" as const,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      ((location: fs.PathLike, options: never) => {
        if (String(location) === root) listings++;
        return fs.readdirSync(location, options);
      }) as typeof fs.readdirSync,
      () => members,
    );
    try {
      if (compiler) topology.refresh(false);
      await topology.whenIdle();
      const restricted = scenario === "counted" || scenario === "excluded";
      topology.setProjectInputs({
        root,
        files: [],
        globs: [path.join(data, "**", "*.json")],
        reloadDirectories: [root],
        reloadDirectoryEntries: restricted
          ? {
              [root]:
                scenario === "counted" ? ["data", "selection.js"] : ["data"],
            }
          : undefined,
      });
      await topology.whenIdle();
      assert.deepEqual(changes.splice(0), []);
      listings = 0;
      if (scenario !== "stale") addData();
      if (scenario !== "pure") fs.writeFileSync(selection, "export {};");
      if (compiler) {
        members = [main, member];
        topology.refresh(true);
      } else {
        deliverWatchEvent(
          recorder.watchers,
          scenario === "selection-first" ? selection : data,
          "change",
        );
      }
      await topology.whenIdle();
      const warm = scenario === "pure" || scenario === "excluded";
      assert.deepEqual(
        changes.map((change) => change.kind),
        [warm ? "project" : "config"],
        "data hid a selection change",
      );
      if (!warm) assert.notEqual(changes[0]!.path, data);
      if (restricted) assert.equal(listings, 0);
      if (compiler) continue;
      for (const name of [data, selection, data]) {
        if (fs.existsSync(name))
          deliverWatchEvent(recorder.watchers, name, "change");
        await topology.whenIdle();
      }
      assert.equal(
        changes.filter((change) => change.kind === "config").length,
        warm ? 0 : 1,
        scenario,
      );
    } finally {
      topology.close();
    }
    assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  }
}
