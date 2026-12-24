import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each file of the project has a watcher of its own exactly where
 * directory watches can lose events without notice, and that the watcher
 * follows the member when another file takes its place.
 *
 * MacOS without event streams is such a place. A file watcher stays with the
 * file it was opened on, so an editor that saves by renaming leaves a watcher
 * on the old file, and the next edit is heard by nobody but the lossy directory
 * watch.
 *
 * 1. Watch the same project under each platform's watches: only macOS without
 *    streams opens one watcher per member, and none for an installed one, whose
 *    open files a large Program could not afford (samchon/ttsc#2962).
 * 2. Replace a member and let its directory name it: the change is reported once
 *    and the member's watcher is opened anew.
 * 3. Replace it with equal bytes and let only its own watcher hear it: nothing is
 *    reported and the watcher is opened anew.
 * 4. Edit it and let only the new watcher hear it: the edit is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual topology opens recorded watchers over real files; the watchers it holds and the changes it reports are observed.
 * @evidence contracts/testing.md#independent-expectations The three authored members fix the expected watchers, and each authored replacement fixes whether bytes moved.
 * @evidence contracts/testing.md#distinguishing-cases A lossy backend against three that announce their losses, a file of the project against an installed one, a replacement heard through the directory against one heard through the file, and moved against equal bytes.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; no compiler or OS subscription starts.
 */
export async function test_watch_topology_watches_each_member_where_directories_lose_events(): Promise<void> {
  for (const [platform, streams] of [
    ["win32", false],
    ["linux", false],
    ["darwin", true],
    ["darwin", false],
  ] as const) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir(`ttsc-watch-members-${platform}-`),
    );
    const source = path.join(root, "src");
    const main = path.join(source, "main.ts");
    const peer = path.join(source, "peer.ts");
    const installed = path.join(root, "node_modules", "pkg", "index.d.ts");
    const members = [main, peer, installed];
    for (const file of members) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "export {};\n");
    }
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    );
    const changes: WatchInputChange[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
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
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members,
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => streams },
    );
    const watching = (location: string): IRecordedWatcher[] =>
      recorder.watchers.filter(
        (watcher) => watcher.active && watcher.location === location,
      );
    const replace = (text: string): void => {
      const saved = path.join(root, "saved.tmp");
      fs.writeFileSync(saved, text);
      fs.renameSync(saved, main);
    };
    const heard = async (
      watcher: IRecordedWatcher,
      event: string,
    ): Promise<WatchInputChange[]> => {
      watcher.listener(event, path.basename(main));
      await topology.whenIdle();
      return changes.splice(0);
    };
    try {
      topology.refresh(false);
      await topology.whenIdle();
      const lossy = platform === "darwin" && !streams;
      assert.deepEqual(
        members.map((file) => watching(file).length),
        lossy ? [1, 1, 0] : [0, 0, 0],
        `${platform}, streams ${streams}`,
      );
      if (!lossy) continue;

      const [first] = watching(main);
      const [untouched] = watching(peer);
      const [directory] = watching(source);
      assert.ok(first && untouched && directory);
      replace("export const a = 1;\n");
      assert.deepEqual(await heard(directory, "rename"), [
        { kind: "compiler", path: main },
      ]);
      const [second, ...rest] = watching(main);
      assert.ok(second);
      assert.deepEqual(rest, []);
      assert.notEqual(second, first, "the directory names a new file");

      replace("export const a = 1;\n");
      assert.deepEqual(await heard(second, "rename"), []);
      const [third] = watching(main);
      assert.ok(third);
      assert.notEqual(third, second, "the file watch meets a new file");

      fs.writeFileSync(main, "export const a = 2;\n");
      assert.deepEqual(await heard(third, "change"), [
        { kind: "compiler", path: main },
      ]);
      assert.deepEqual(watching(peer), [untouched]);
    } finally {
      topology.close();
    }
    assert.ok(recorder.watchers.every(({ active }) => !active));
  }
}
