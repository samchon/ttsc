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
 * Verifies `TTSC_WATCH_DEBUG_INPUTS` tells which watches opened and ended, what
 * they heard and what was decided, and changes no decision.
 *
 * A watch that starts no build says nothing by itself. Its log must tell an
 * event that never came from one that was heard and decided against
 * (samchon/ttsc#3717).
 *
 * 1. Watch one project with the variable and one without it.
 * 2. Edit a member and a declared input, add a source, and let the system end the
 *    watch of the project with an error.
 * 3. Compare what both reported, and read the lines of the first.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case reads the lines it hands to its owner and the changes it reports.
 * @evidence contracts/testing.md#independent-expectations The case itself makes each edit and supplies the error, so it knows each path, lane and message that a line has to hold.
 * @evidence contracts/testing.md#distinguishing-cases The same steps run with and without the variable. Both report the same changes and errors, and only the first writes lines. The edit, the declared input, the new source and the ended watch each have a line of their own.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and a supplied compiler listing. It starts no compiler and no watcher of the system.
 */
export async function test_a_watch_that_is_asked_tells_what_it_heard_and_decided(): Promise<void> {
  const asked = await runWatch("1");
  const silent = await runWatch("");
  assert.deepEqual(asked.reported, silent.reported);
  assert.deepEqual(asked.reported, [
    "compiler src/main.ts",
    "project notes.txt",
    "topology",
    "lost . watch died",
  ]);
  assert.deepEqual(silent.lines, []);

  const { root } = asked;
  const told = (what: string): Record<string, unknown>[] =>
    asked.lines.flatMap((line) => {
      const prefix = `[ttsc:debug] ${what} `;
      return line.startsWith(prefix)
        ? [JSON.parse(line.slice(prefix.length)) as Record<string, unknown>]
        : [];
    });
  for (const line of asked.lines) assert.match(line, /^\[ttsc:debug\] .*\n$/);
  const opened = told("watch opened");
  assert.ok(
    opened.some(
      ({ identity, lane, location, registration }) =>
        lane === "compiler" &&
        location === root &&
        registration === root &&
        typeof identity === "string",
    ),
  );
  const heard = told("watch heard");
  for (const [name, rename] of [
    ["src/main.ts", false],
    ["notes.txt", false],
    ["src/added.ts", true],
  ] as const)
    assert.ok(
      heard.some(
        (event) =>
          event.lane === "compiler" &&
          event.changed === path.join(root, name) &&
          event.rename === rename &&
          event.gap === false,
      ),
      name,
    );
  for (const { at } of [...opened, ...heard])
    assert.equal(new Date(at as string).toISOString(), at);
  assert.ok(
    told("project-input decision").some(
      ({ contentChanged, namedChange, notify }) =>
        namedChange === path.join(root, "notes.txt") &&
        contentChanged === true &&
        notify === true,
    ),
  );
  const added = path.join(root, "src", "added.ts");
  // The search after the ended watch may look at the folder once more.
  assert.equal(told("compiler directory refresh")[0]?.changed, added);
  assert.deepEqual(
    told("compiler topology changed").map((moved) => [
      moved.added,
      moved.removed,
    ]),
    [[1, 0]],
  );
  const [ended] = told("watch ended");
  assert.equal(ended?.location, root);
  assert.equal(ended?.gone, false);
  assert.equal(ended?.error, "Error: watch died");
}

/** Take one project through every step, and return what its owner was told. */
async function runWatch(
  debug: string,
): Promise<{ lines: string[]; reported: string[]; root: string }> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-told-"));
  const main = path.join(root, "src", "main.ts");
  const notes = path.join(root, "notes.txt");
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "notes.txt": "one\n",
    "src/main.ts": "export const a = 1;\n",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["src"],
    }),
  });
  const members = [main];
  const lines: string[] = [];
  const reported: string[] = [];
  const failures: ((error: Error) => void)[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const named = (location: string): string =>
    path.relative(root, location).split(path.sep).join("/") || ".";
  const topology = new WatchTopology(
    {
      cwd: root,
      emit: false,
      env: { TTSC_WATCH_DEBUG_INPUTS: debug },
      files: [],
      projectRoot: root,
      tsconfig,
    },
    {
      onDebug: (text) => lines.push(text),
      onError: (location, error) =>
        reported.push(`lost ${named(location)} ${(error as Error).message}`),
      onInputChange: ({ kind, path: location }: WatchInputChange) =>
        reported.push(
          `${kind} ${location === undefined ? "(unnamed)" : named(location)}`,
        ),
      onTopologyChange: () => reported.push("topology"),
    },
    (location, recursive, listener) => {
      const watcher = recorder.openDirectoryWatch(
        location,
        recursive,
        listener,
      );
      return {
        close: () => watcher.close(),
        on: (event, report) => {
          if (location === root) failures.push(report);
          return watcher.on(event, report);
        },
      };
    },
    recorder.openFileWatch,
    fs.readdirSync,
    () => members.slice(),
    undefined,
    undefined,
    undefined,
    undefined,
    { platform: "linux", streams: () => false },
  );
  const tell = async (location: string, event: string): Promise<void> => {
    deliverWatchEvent(recorder.watchers, location, event);
    await topology.whenIdle();
  };
  try {
    topology.refresh(false);
    topology.setProjectInputs({ files: [notes], globs: [], root });
    await topology.whenIdle();
    reported.length = 0;

    fs.writeFileSync(main, "export const a = 22;\n");
    await tell(main, "change");
    fs.writeFileSync(notes, "two and more\n");
    await tell(notes, "change");
    const added = path.join(root, "src", "added.ts");
    fs.writeFileSync(added, "export const b = 1;\n");
    members.push(added);
    await tell(added, "rename");
    assert.notEqual(failures.length, 0);
    failures[0]!(new Error("watch died"));
    await topology.whenIdle();
  } finally {
    topology.close();
  }
  return { lines, reported, root };
}
