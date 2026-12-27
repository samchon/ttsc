import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { pluginSourceState } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceState";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies reattachment preserves changes across a gap in coverage (#3251).
 *
 * 1. Edit a polled file and attach a silent native observer before a tick.
 * 2. Move the root with a pending event and check recursive plugin coverage.
 * 3. Reattach between two slices of a wave and replace one owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer captures real files and reports changed spellings to their current owners under supplied watch and poll operations.
 * @evidence contracts/testing.md#independent-expectations Only the written files changed. The first and last still belong to a live registration, while the replaced owner has delivered a fresh answer.
 * @evidence contracts/testing.md#distinguishing-cases Silent attachment, queued changes, consumed conditions, an untouched tree and a superseded registration distinguish replay from dropping or broadcasting changes.
 * @evidence contracts/testing.md#execution-ownership The unit owns every notification, timer turn and disposal. An authored build environment avoids a Go process and no native watcher opens.
 */
export async function test_input_observer_reanchors(): Promise<void> {
  const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-reattach-"));
  const root = path.join(base, "project");
  fs.mkdirSync(root);
  const plugin = path.join(root, "plugin");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/unplugin/test/fixtures/plugin-source-baseline",
    ),
    plugin,
  );
  const files = Array.from({ length: 65 }, (_, i) =>
    path.join(root, `source-${i}.ts`),
  );
  for (const file of files) fs.writeFileSync(file, "before");
  const first = files[0]!;
  const last = files.at(-1)!;
  const live = path.join(root, "live");
  const replaced = path.join(root, "replaced");
  const filesystem = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    buildEnvironments: supplyBuildEnvironments("environment").readings,
  };
  const reports: string[][] = [];
  const trees: string[] = [];
  let emit!: (type: string, file: string | null) => void;
  const observer = createInputObserver(
    ({ reload, reloadInputs }) => {
      assert.deepEqual([...reload], [live]);
      reports.push([...(reloadInputs?.get(live) ?? [])]);
    },
    {
      filesystem,
      caseSensitive: () => true,
      poll: () => ({ close() {} }),
      watch(_directory, listener) {
        emit = listener;
        return {
          close() {},
          track(file, subtree) {
            if (subtree) trees.push(file);
          },
        };
      },
    },
    true,
  );
  try {
    observer.open(root, true);
    observer.replace(live, [{ file: first }]);
    fs.writeFileSync(first, "changed during polling");
    observer.open(root, false);
    await observerWaves();
    assert.deepEqual(
      reports.splice(0),
      [[first]],
      "recheck after switching to native observation",
    );

    observer.replace(live, [{ file: last }]);
    observer.replace(plugin, [
      {
        file: plugin,
        evidence: {
          identity: plugin,
          missing: false,
          state: {
            codec: "tree",
            digest: pluginSourceState(
              plugin,
              undefined,
              undefined,
              filesystem,
            )!,
          },
        },
      },
    ]);
    trees.length = 0;
    fs.writeFileSync(last, "queued");
    emit("change", last);
    observer.open(base, false);
    assert.deepEqual(trees, [plugin]);
    await observerWaves();
    assert.deepEqual(reports.splice(0), [[last]]);

    observer.forget(plugin);
    observer.replace(
      live,
      files.map((file) => ({ file })),
    );
    observer.replace(replaced, [{ file: first }]);
    fs.writeFileSync(first, "consumed");
    fs.writeFileSync(last, "outstanding");
    emit("change", first);
    // The first slice runs before this timer and queues its continuation
    // behind it. No elapsed time or native event determines the transition.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(reports, []);
    observer.open(root, false);
    observer.replace(replaced, [{ file: first }]);
    await observerWaves();
    assert.deepEqual(reports, [[first, last]]);
  } finally {
    await observer.dispose();
  }
}
