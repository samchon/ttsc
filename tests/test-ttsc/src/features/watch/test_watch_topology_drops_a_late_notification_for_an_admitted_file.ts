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
 * Verifies a notification that comes after its file was read tells of no edit.
 *
 * A system can tell of a new file more than once, and late. A build for each of
 * these notifications would repeat a result that already holds the file.
 *
 * 1. Supply a new member and tell of its directory: one new Program is asked for,
 *    by the name of the member.
 * 2. Tell of the member again after only its times moved: nothing is reported.
 *    Write another text: one edit is reported.
 * 3. Change the text and restore it before the watch decides: no edit is reported,
 *    but one rewrite is. A build that ran meanwhile may have read what stood
 *    between (samchon/ttsc#2306).
 *
 * @evidence contracts/testing.md#behavioral-verification The real watch decides recorded notifications over real files, and the case reads the changes, rewrites and reloads it reports.
 * @evidence contracts/testing.md#independent-expectations The authored texts fix which notification follows an edit, and the compiler's members are supplied apart from the files.
 * @evidence contracts/testing.md#distinguishing-cases The same file is told of with equal bytes, with others, and with bytes that left and returned.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_drops_a_late_notification_for_an_admitted_file() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-late-notification-"),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "commonjs", noEmit: true, strict: true },
      include: ["src"],
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "src", "seed.ts"),
    "export const seed = 1;\n",
    "utf8",
  );

  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const changes: WatchInputChange[] = [];
  const rewrites: { change: WatchInputChange; changedAt: number }[] = [];
  let topologyChanges = 0;
  let compilerInputs = [path.join(root, "src", "seed.ts")];
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onRewrite: (change, changedAt) => rewrites.push({ change, changedAt }),
      onTopologyChange: () => {
        topologyChanges += 1;
      },
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => compilerInputs,
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    changes.length = 0;
    topologyChanges = 0;

    const value = path.join(root, "src", "later", "value.ts");
    fs.mkdirSync(path.dirname(value));
    fs.writeFileSync(value, "export const value = 1;\n", "utf8");
    compilerInputs = [...compilerInputs, value];
    deliverWatchEvent(watchers, path.dirname(value), "rename");
    await topology.whenIdle();
    assert.equal(topologyChanges, 0);
    assert.deepEqual(changes.splice(0), [
      { invalidate: true, kind: "compiler", path: value },
    ]);

    fs.utimesSync(value, new Date(0), new Date(0));
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.deepEqual(
      [...changes],
      [],
      "a notification for bytes the refresh admitted was reported",
    );

    fs.writeFileSync(value, "export const value = 2;\n", "utf8");
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.deepEqual(
      changes.map((change) => change.path),
      [value],
      "an edit after admission was not reported",
    );
    assert.deepEqual(changes, [{ kind: "compiler", path: value }]);
    assert.equal(topologyChanges, 0);

    // The file leaves its text and returns to it before the watch decides, so
    // only its metadata tells that something stood between.
    rewrites.length = 0;
    fs.writeFileSync(value, "export const value = 33;\n", "utf8");
    fs.writeFileSync(value, "export const value = 2;\n", "utf8");
    fs.utimesSync(value, new Date(), new Date(Date.now() + 1_000));
    deliverWatchEvent(watchers, value, "change");
    await topology.whenIdle();
    assert.equal(changes.length, 1, "a restored text is no edit by itself");
    assert.deepEqual(
      rewrites.map(({ change }) => change),
      [{ kind: "compiler", path: value }],
      "the caller learns that the file was written again",
    );
  } finally {
    topology.close();
  }
  assert.ok(watchers.every((watcher) => !watcher.active));
}
