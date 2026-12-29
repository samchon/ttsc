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
 * 2. Edit a member and a declared input, and add a source.
 * 3. Write a file of ttsc's own build cache, then edit the member again and lose
 *    the name of that event.
 * 4. Let the system end the watch of the project with an error, and refuse to open
 *    it again.
 * 5. Compare what both reported, and read the lines of the first. The event in the
 *    cache was told and never decided on, and the search holds the stamps that
 *    it compared for each member.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case reads the lines it hands to its owner and the changes it reports.
 * @evidence contracts/testing.md#independent-expectations The case itself makes each edit and supplies the error, so it knows each path, lane and message that a line has to hold. The stamps of the search are checked against the sizes it wrote and the time the system gives.
 * @evidence contracts/testing.md#distinguishing-cases The same steps run with and without the variable. Both report the same changes and errors, and only the first writes lines. The edit, the declared input, the new source, the search and the ended and the refused watch each have a line of their own. Only the event in the cache has a line of what was told and none of what was heard. The search compared an edited member, whose two stamps differ, and an unedited one, whose stamps are equal.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and a supplied compiler listing. It starts no compiler and no watcher of the system.
 */
export async function test_a_watch_that_is_asked_tells_what_it_heard_and_decided(): Promise<void> {
  const asked = await runWatch("1");
  const silent = await runWatch("");
  assert.deepEqual(asked.reported, silent.reported);
  assert.deepEqual(asked.reported, [
    "compiler src/main.ts",
    "project notes.txt",
    "compiler src/added.ts",
    "compiler src/main.ts",
    "lost . watch died",
    "lost . watch refused",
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
  const said = told("watch told");
  for (const { at } of [...opened, ...said, ...heard])
    assert.equal(new Date(at as string).toISOString(), at);
  const source = path.join(root, "src");
  assert.ok(
    said.some(
      ({ current, event, filename, lane, location }) =>
        current === true &&
        event === "rename" &&
        filename === "cache" &&
        lane === "compiler" &&
        location === source,
    ),
  );
  assert.ok(
    heard.every(({ changed }) => changed !== path.join(source, "cache")),
  );
  assert.ok(
    said.some(
      ({ filename, gap, location }) =>
        filename === null && gap === true && location === source,
    ),
  );
  const [searched] = told("watch searched");
  assert.deepEqual(searched?.locations, [source]);
  const main = path.join(source, "main.ts");
  assert.deepEqual(searched?.edits, [main]);
  const compared = searched?.compared as {
    age: number;
    file: string;
    read: string;
    stored: string;
  }[];
  assert.deepEqual(compared.map(({ file }) => file).sort(), [
    path.join(source, "added.ts"),
    main,
  ]);
  for (const { age, file, read, stored } of compared) {
    assert.equal(typeof age, "number", file);
    const { mtimeNs } = fs.statSync(file, { bigint: true });
    assert.ok(read.startsWith(`${mtimeNs}:`), file);
    // `a = 22;` had one byte less than `a = 333;`.
    if (file === main) {
      assert.match(stored, /:21$/);
      assert.match(read, /:22$/);
    } else assert.equal(stored, read);
  }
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
  assert.deepEqual(
    told("watch refused").map(({ error, lane, location }) => [
      error,
      lane,
      location,
    ]),
    [["Error: watch refused", "compiler", root]],
  );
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
  let refuses = false;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const named = (location: string): string =>
    path.relative(root, location).split(path.sep).join("/") || ".";
  const topology = new WatchTopology(
    {
      cacheDir: path.join(root, "src", "cache"),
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
      if (refuses && location === root) {
        refuses = false;
        throw new Error("watch refused");
      }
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
    await tell(path.join(root, "src", "cache"), "rename");
    fs.writeFileSync(main, "export const a = 333;\n");
    const source = recorder.watchers.find(
      ({ active, location }) => active && location === path.join(root, "src"),
    );
    assert.ok(source);
    source.listener("change", null);
    await topology.whenIdle();
    assert.notEqual(failures.length, 0);
    refuses = true;
    failures[0]!(new Error("watch died"));
    await topology.whenIdle();
  } finally {
    topology.close();
  }
  return { lines, reported, root };
}
