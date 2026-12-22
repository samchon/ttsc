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
 * Verifies a declared glob names files segment by segment, walks only the
 * folders that can hold a match, and the deepest of nested globs explains a new
 * member.
 *
 * 1. Declare every file of a folder, a folder's guides below any sibling, and one
 *    character names: only the folders those patterns lead through are listed.
 * 2. Edit a match of each pattern and its nearest other file: only the match is
 *    reported.
 * 3. Declare a glob inside the territory of another, whose root is a reload
 *    directory, and create the inner root with its first Program member: it is
 *    data and reloads no selection.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology walks real folders through a counted reader and decides recorded notifications.
 * @evidence contracts/testing.md#independent-expectations The authored tree and patterns fix which folders and files belong.
 * @evidence contracts/testing.md#distinguishing-cases Each match has a neighbor that differs in depth, folder name or name length, and the nested globs differ only in where they start.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_matches_a_declared_glob_segment_by_segment(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-glob-segments-"),
  );
  const write = (name: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"value":1}\n');
    return file;
  };
  const files = [
    ["docs/top.txt", true],
    ["docs/a/deep.md", false],
    ["docs/a/guide/start.md", true],
    ["docs/a/guide/more/start.md", false],
    ["docs/a/other/start.md", false],
    ["notes/a.md", true],
    ["notes/ab.md", false],
  ] as const;
  for (const [name] of files) write(name);
  const main = write("src/main.ts");
  const data = path.dirname(write("data/readme.txt"));
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: { noEmit: true },
      files: ["src/main.ts"],
    }),
  );

  let members = [main];
  const listed = new Set<string>();
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    ((location: fs.PathLike, options?: unknown) => {
      listed.add(
        path.relative(root, String(location)).split(path.sep).join("/"),
      );
      return fs.readdirSync(location, options as never);
    }) as typeof fs.readdirSync,
    () => members,
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();

    // 1.
    listed.clear();
    topology.setProjectInputs({
      files: [],
      globs: [
        path.join(root, "docs", "*"),
        path.join(root, "docs", "*", "guide", "*.md"),
        path.join(root, "notes", "?.md"),
      ],
      root,
    });
    assert.deepEqual([...listed].sort(), [
      "docs",
      "docs/a",
      "docs/a/guide",
      "notes",
    ]);
    await topology.whenIdle();

    // 2.
    for (const [name, reported] of files) {
      const file = path.join(root, name);
      changes.length = 0;
      fs.writeFileSync(file, '{"value":22}\n');
      deliverWatchEvent(recorder.watchers, file, "change");
      await topology.whenIdle();
      assert.deepEqual(
        changes,
        reported ? [{ kind: "project", path: file }] : [],
        name,
      );
    }

    // 3.
    topology.setProjectInputs({
      files: [],
      globs: [
        path.join(data, "**", "*.json"),
        path.join(data, "api", "**", "*.json"),
      ],
      reloadDirectories: [data],
      root,
    });
    await topology.whenIdle();
    changes.length = 0;
    const member = write("data/api/first.json");
    members = [main, member];
    topology.refresh(true);
    await topology.whenIdle();
    assert.deepEqual(changes, [
      { invalidate: true, kind: "project", path: member },
    ]);
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
