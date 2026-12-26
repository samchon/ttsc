import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the CLI topology reports delegated SDK edits through the plugin
 * change lane without listing the compiler or subscribing to SDK files.
 *
 * 1. Publish ordinary source and exact workspace metadata. Edit only the external
 *    SDK and retain its baseline through a source-only publication. Observe one
 *    plugin invalidation.
 * 2. Publish a repair detected before admission. Verify one immediate event and no
 *    repeated event once its refreshed baseline is installed.
 * 3. Remove the workspace publication, edit again, and verify no reading waits.
 * 4. Publish 257 entries and edit the last one twice. Republish equivalent
 *    evidence between batches. Both edits reach the second reading (#3230).
 *    Closing cancels the waiting reading and silences one already running.
 *
 * @evidence contracts/testing.md#behavioral-verification Real metadata replay observes the edited external file and sends an actual plugin input change, while the listing and native-subscription seams reveal no additional work for the SDK.
 * @evidence contracts/testing.md#independent-expectations The real file edit is the only mutation after initial registration. Its literal path and the known source-only publication determine the expected plugin callback.
 * @evidence contracts/testing.md#distinguishing-cases A source-only publication preserves SDK observation. A verified change before recovery publication is delivered once, and a witness refusal alone reports no change. An empty workspace retires the observation. Equivalent reports preserve both the scheduled callback and its cursor. Closing retires the last reading.
 * @evidence contracts/testing.md#execution-ownership Uses native temporary files and the actual topology with recorded native subscriptions, supplied compiler membership and supplied poll times, so nothing waits for a clock. Closes the topology in finally.
 */
export async function test_watch_topology_observes_delegated_workspace_metadata(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-workspace-project-"),
  );
  const sdk = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-workspace-sdk-"),
  );
  const config = path.join(root, "tsconfig.json");
  const source = path.join(root, "main.ts");
  const plugin = path.join(root, "plugin");
  const tool = path.join(sdk, "go");
  fs.writeFileSync(config, '{"files":["main.ts"]}');
  fs.writeFileSync(source, "export {};");
  fs.mkdirSync(plugin);
  fs.writeFileSync(path.join(plugin, "plugin.go"), "package plugin\n");
  fs.writeFileSync(tool, "delegated executable");
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.add(witness, tool);
  const recorded = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  let waiting: (() => void) | undefined;
  const scheduled = (): (() => void) => {
    assert.ok(waiting, "no metadata reading waits");
    return waiting;
  };
  const poll = (): void => {
    const run = scheduled();
    waiting = undefined;
    run();
  };
  let listings = 0;
  const topology = new WatchTopology(
    { cwd: root, files: [], tsconfig: config },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorded.openDirectoryWatch,
    recorded.openFileWatch,
    fs.readdirSync,
    () => {
      ++listings;
      return [source];
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (run) => {
      assert.equal(waiting, undefined, "two metadata readings wait");
      waiting = run;
      return () => {
        waiting = undefined;
      };
    },
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    assert.equal(waiting, undefined);
    const before = listings;
    topology.setExtraInputs(
      [plugin],
      undefined,
      PluginBuildEnvironmentWitness.watchInputs([witness], root),
    );
    await topology.whenIdle();
    poll();
    assert.deepEqual(changes, []);
    const count = recorded.watchers.length;
    fs.appendFileSync(tool, " edited");
    topology.setExtraInputs([plugin]);
    poll();
    assert.deepEqual(changes, [{ kind: "plugin", path: tool }]);
    poll();
    assert.equal(changes.length, 1, "one edit is reported once");
    assert.equal(listings, before);
    assert.equal(recorded.watchers.length, count);
    changes.length = 0;
    const failed: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.add(failed, tool);
    const refused: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.refuse(refused, tool);
    const recovery: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.retainForRecovery(recovery, failed);
    PluginBuildEnvironmentWitness.retainForRecovery(recovery, refused);
    fs.appendFileSync(tool, " repaired before admission");
    const moved: string[] = [];
    const baseline = new Map(
      PluginBuildEnvironmentWitness.retryBaseline(recovery, (key) =>
        moved.push(key),
      ),
    );
    assert.deepEqual(moved, [tool]);
    PluginBuildEnvironmentWitness.retryBaseline(refused, () =>
      assert.fail("refusal alone is not movement"),
    );
    topology.setExtraInputs(
      [plugin],
      undefined,
      PluginBuildEnvironmentWitness.watchInputs([baseline], root),
      moved,
    );
    assert.deepEqual(changes, [{ kind: "plugin", path: tool }]);
    poll();
    assert.deepEqual(changes, [{ kind: "plugin", path: tool }]);
    topology.setExtraInputs([plugin], undefined, {});
    fs.appendFileSync(tool, " after retirement");
    assert.equal(waiting, undefined, "a retired workspace is still read");
    assert.deepEqual(changes, [{ kind: "plugin", path: tool }]);

    changes.length = 0;
    const many: PluginBuildEnvironmentWitness.Record = new Map();
    for (let index = 0; index < 256; ++index)
      PluginBuildEnvironmentWitness.add(many, path.join(sdk, `no${index}`));
    PluginBuildEnvironmentWitness.add(many, tool);
    topology.setExtraInputs(
      [plugin],
      undefined,
      PluginBuildEnvironmentWitness.watchInputs([many], root),
    );
    for (const round of [1, 2]) {
      fs.appendFileSync(tool, ` in the second batch ${round}`);
      poll();
      assert.equal(changes.length, round - 1, "one reading takes 256 entries");
      if (round === 1) {
        const pending = scheduled();
        topology.setExtraInputs(
          [plugin],
          undefined,
          PluginBuildEnvironmentWitness.watchInputs([many], root),
        );
        assert.equal(
          scheduled(),
          pending,
          "equivalent publication postponed the reading",
        );
      }
      poll();
      assert.equal(changes.length, round, "the next reading takes the rest");
    }
    assert.deepEqual(changes[1], { kind: "plugin", path: tool });

    const running = scheduled();
    topology.close();
    assert.equal(waiting, undefined, "a closed topology still reads");
    running();
    assert.equal(waiting, undefined);
    assert.equal(changes.length, 2);
  } finally {
    topology.close();
  }
}
