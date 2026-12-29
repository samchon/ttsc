import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { directoryIdentity } from "../../../../../packages/ttsc/src/launcher/internal/watch/directoryIdentity";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch of a folder that cannot be read counts as failed, while
 * one of a removed folder does not (samchon/ttsc#3997).
 *
 * A folder that is gone is news of its own: its watch is opened again each time
 * and no loss is told. A folder that only refuses the look still stands. Taken
 * for a gone one, its loss reached nobody and every end opened it again.
 *
 * 1. Take the right to read away from the folder above a watched one, end the
 *    watch, and give the right back. The loss is told.
 * 2. Do it again: the watch is not opened a second time without a pause.
 * 3. End a watch with the error for a missing path while the folder refuses the
 *    look, as Windows does during a removal. Nothing is told, and each end
 *    opens the watch again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology looks at a real folder without the right to read it. The case observes what is told and how often the watch opens.
 * @evidence contracts/testing.md#independent-expectations The case takes the right away and names the error of each end, so it knows which folder still stands.
 * @evidence contracts/testing.md#distinguishing-cases A source folder, a plugin source and the project inputs each decide the end by themselves. The two errors differ in nothing but the code.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects and recorded watches. Its supplied pause never ends, and it starts no process. Windows and an administrator can read every folder, so the case ends there.
 */
export async function test_a_watch_of_an_unreadable_folder_failed_and_is_not_gone(): Promise<void> {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const failures = new TestFailureLedger();
  for (const lane of LANES) {
    await failures.rowAsync(`unreadable: ${lane.name}`, () =>
      endTwice(lane, new Error("ended"), (told, openings) => {
        assert.ok(told.includes("ended"), "the loss reached nobody");
        assert.ok(openings <= 1, `opened ${openings} times without a pause`);
      }),
    );
    await failures.rowAsync(`being removed: ${lane.name}`, () =>
      endTwice(
        lane,
        Object.assign(new Error("removed"), { code: "ENOENT" }),
        (told, openings) => assert.deepEqual([told, openings], [[], 2]),
      ),
    );
  }
  failures.throwIfFailed("an unreadable folder was taken for a gone one");
}

interface Lane {
  name: string;
  /** The watched folder, below the root of the row. */
  folder: string;
  recursive: boolean;
}

const LANES: readonly Lane[] = [
  { name: "a source folder", folder: "project/src", recursive: false },
  { name: "a plugin source", folder: "plugin", recursive: false },
  { name: "the project inputs", folder: "project", recursive: true },
];

/** End the watch of one lane twice while its folder refuses every look. */
async function endTwice(
  lane: Lane,
  error: Error,
  verify: (told: string[], openings: number) => void,
): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-shut-"));
  const cwd = path.join(root, "project");
  const main = path.join(cwd, "src", "main.ts");
  const folder = path.join(root, ...lane.folder.split("/"));
  TestProject.writeFiles(root, {
    "plugin/main.go": "package main\n",
    "project/rules/schema.json": "{}\n",
    "project/src/main.ts": "export {};\n",
    "project/tsconfig.json": '{"files":["src/main.ts"]}',
  });

  const told: string[] = [];
  let openings = 0;
  let end: ((error: Error) => void) | undefined;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd,
      files: [],
      projectRoot: cwd,
      tsconfig: path.join(cwd, "tsconfig.json"),
    },
    {
      onError: (_location, cause) => told.push((cause as Error).message),
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) => {
      const watcher = recorder.openDirectoryWatch(
        location,
        recursive,
        listener,
      );
      if (location !== folder || recursive !== lane.recursive) return watcher;
      ++openings;
      return {
        close: () => watcher.close(),
        on: (_event, report) => {
          end = report;
        },
      };
    },
    recorder.openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    async () => [main],
    async () => ({ files: [], places: [] }),
    { platform: "linux", streams: () => false },
    // No pause ends, so nothing opens again after one.
    () => () => undefined,
  );
  try {
    topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
    topology.setExtraInputs([path.join(root, "plugin")]);
    topology.setProjectInputs({
      files: [path.join(cwd, "rules", "schema.json")],
      globs: [],
      root: cwd,
    });
    await topology.whenIdle();
    assert.deepEqual(told, []);
    assert.notEqual(openings, 0, "the folder was never watched");

    openings = 0;
    for (const _ of [1, 2]) {
      fs.chmodSync(root, 0o000);
      try {
        assert.equal(directoryIdentity(folder), undefined, "it can be read");
        end!(error);
      } finally {
        fs.chmodSync(root, 0o700);
      }
      await topology.whenIdle();
    }
    verify(told, openings);
  } finally {
    topology.close();
  }
}
