import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/**
 * Verifies a watch that ended and cannot be opened at once is opened later,
 * without a build, and what changed meanwhile is reported (samchon/ttsc#3803).
 *
 * It stayed closed until the next build, and no edit below it could start that
 * build. A network drive that went away for a moment was never heard again.
 *
 * 1. Watch one project. Nothing waits while no watch ended.
 * 2. End the watch of one lane and refuse every attempt to open it. The delay
 *    doubles from a second to a minute, each round tries once, and each failure
 *    is told once.
 * 3. Edit what the lane watches and accept the next attempt: that edit is
 *    reported, and the rounds end.
 * 4. Edit it again: the watch that was opened hears it. End the watch once more:
 *    the delay begins with a second again.
 * 5. Remove a watched directory while its watch is closed: no attempt is made
 *    until it is there again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology registers, loses and opens recorded watches over real files. The case observes attempts, delays, messages and reported changes.
 * @evidence contracts/testing.md#independent-expectations The case ends and refuses each watch and makes each edit, so it knows what is closed and what changed meanwhile.
 * @evidence contracts/testing.md#distinguishing-cases Every lane has a handler of its own that can forget the attempt. A topology that waits for a build never tries again, one that retries at once has no doubled delay, and one that tells every failure repeats its message.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and supplied listings. It ends the timers itself and starts no process.
 */
export async function test_watch_topology_opens_an_ended_watch_later(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const lane of LANES)
    await failures.rowAsync(lane.name, () => reopen(lane));
  await failures.rowAsync("a directory that is missing", waitForDirectory);
  failures.throwIfFailed("a watch that ended was not opened later");
}

interface Places {
  cwd: string;
  main: string;
  missing: string;
  plugin: string;
  schema: string;
}

type Asked = { file: boolean; location: string; recursive: boolean };

interface Lane {
  name: string;
  /** The system whose rules the watches follow. */
  platform: "darwin" | "linux";
  /** Whether a registration is the one this row ends and refuses. */
  watches: (places: Places, asked: Asked) => boolean;
  /** The file this row writes while the watch is closed. */
  edits: (places: Places) => string;
  /** The changes that have to follow. */
  reports: string[];
  /** What is told of the end and the refusals. */
  told: string[];
  /** Whether the place is given up once the file is there. */
  arrives?: true;
}

const LANES: readonly Lane[] = [
  {
    name: "a source directory",
    platform: "linux",
    watches: ({ main }, { file, location, recursive }) =>
      !file && !recursive && location === path.dirname(main),
    edits: ({ main }) => main,
    reports: ["compiler src/main.ts"],
    told: ["ended", "refused"],
  },
  {
    name: "a member's own watch",
    platform: "darwin",
    watches: ({ main }, { file, location }) => file && location === main,
    edits: ({ main }) => main,
    reports: ["compiler src/main.ts"],
    told: ["ended", "refused"],
  },
  {
    name: "a plugin source",
    platform: "linux",
    watches: ({ plugin }, { file, location }) => !file && location === plugin,
    edits: ({ plugin }) => path.join(plugin, "main.go"),
    // The input, and what its directory holds once it is watched again.
    reports: ["plugin ../plugin", "plugin ../plugin/main.go"],
    told: ["ended", "refused"],
  },
  {
    name: "a project input",
    platform: "linux",
    watches: ({ cwd }, { file, location, recursive }) =>
      !file && recursive && location === cwd,
    edits: ({ schema }) => schema,
    reports: ["project rules/schema.json"],
    told: ["ended", "refused"],
  },
  {
    name: "the place of an unresolved import",
    platform: "linux",
    watches: ({ missing }, { file, location }) =>
      !file && location === path.dirname(missing),
    edits: ({ missing }) => missing,
    reports: ["compiler vendor/missing.ts"],
    // One end alone is no failure yet: the place is asked again at once.
    told: ["refused"],
    arrives: true,
  },
];

/** Open the watches of one project, and let the row end and refuse some. */
async function open(
  platform: Lane["platform"],
  watches: (places: Places, asked: Asked) => boolean,
) {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-end-"));
  const cwd = path.join(root, "project");
  const places: Places = {
    cwd,
    main: path.join(cwd, "src", "main.ts"),
    missing: path.join(cwd, "vendor", "missing.ts"),
    plugin: path.join(root, "plugin"),
    schema: path.join(cwd, "rules", "schema.json"),
  };
  const { main, missing, plugin, schema } = places;
  const tsconfig = path.join(cwd, "tsconfig.json");
  fs.mkdirSync(path.dirname(missing), { recursive: true });
  TestProject.writeFiles(root, {
    "plugin/main.go": "package main\n",
    "project/rules/schema.json": "{}\n",
    "project/src/main.ts": "export {};\n",
    "project/tsconfig.json": '{"files":["src/main.ts"]}',
  });

  const state = { attempts: 0, refusing: false };
  const changes: string[] = [];
  const told: string[] = [];
  let fail: ((error: Error) => void) | undefined;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  /** Pass a registration on, and keep the way to end one of the row's. */
  const pass = <T extends { close(): void }>(
    asked: Asked,
    register: () => T,
  ) => {
    const mine = watches(places, asked);
    if (mine) {
      ++state.attempts;
      if (state.refusing) throw new Error("refused");
    }
    const watcher = register();
    return {
      close: () => watcher.close(),
      on: (_event: "error", report: (error: Error) => void): void => {
        if (mine) fail = report;
      },
    };
  };
  const topology = new WatchTopology(
    { cwd, files: [], projectRoot: cwd, tsconfig },
    {
      onError: (_location, error) => told.push((error as Error).message),
      onInputChange: ({ kind, path: file }) =>
        changes.push(
          `${kind} ${file && path.relative(cwd, file).split(path.sep).join("/")}`,
        ),
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) =>
      pass({ file: false, location, recursive }, () =>
        recorder.openDirectoryWatch(location, recursive, listener),
      ),
    ((location: string, ...rest: [fs.WatchOptions, () => void]) =>
      pass({ file: true, location, recursive: false }, () =>
        recorder.openFileWatch(location, ...rest),
      )) as unknown as typeof recorder.openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    async () => [main],
    async () => ({ files: [], places: [{ kind: "file", path: missing }] }),
    { platform, streams: () => false },
  );
  topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
  topology.setExtraInputs([plugin]);
  topology.setProjectInputs({ files: [schema], globs: [], root: cwd });
  topology.followUnresolvedImports("../vendor/missing");
  await topology.whenIdle();
  assert.deepEqual([changes.splice(0), told], [[], []]);
  return {
    changes,
    /** End the row's watch, as the system does. */
    end: async (): Promise<void> => {
      assert.ok(fail, "the row's watch was never opened");
      fail(new Error("ended"));
      await topology.whenIdle();
    },
    places,
    recorder,
    /** Let the waiting time pass once, and return how long it was. */
    round: async (): Promise<number[]> => {
      const waited = expireAllTimers();
      await topology.whenIdle();
      return waited;
    },
    state,
    told,
    topology,
  };
}

async function reopen(lane: Lane): Promise<void> {
  const watch = await open(lane.platform, lane.watches);
  const { changes, places, recorder, state, told, topology } = watch;
  const edited = lane.edits(places);
  /** End the rounds; each watch that was opened is looked at at most twice. */
  const rest = async (): Promise<void> => {
    for (let left = 3; (await watch.round()).length !== 0; )
      assert.notEqual(--left, 0, "the rounds go on with every watch open");
  };
  try {
    // 1.
    assert.notEqual(state.attempts, 0, "the row's watch was never opened");
    assert.deepEqual(expireAllTimers(), [], "a watch that stands waits");

    // 2.
    state.refusing = true;
    await watch.end();
    const waited: number[] = [];
    for (let count = 0; count < 8; ++count) {
      state.attempts = 0;
      waited.push(...(await watch.round()));
      assert.equal(state.attempts, 1, `attempts of round ${count}`);
    }
    assert.deepEqual(
      waited,
      [1, 2, 4, 8, 16, 32, 60, 60].map((seconds) => seconds * 1_000),
    );
    assert.deepEqual(told.splice(0).sort(), lane.told);
    assert.deepEqual(changes, []);

    // 3.
    fs.writeFileSync(edited, "written while nothing listened\n");
    state.refusing = false;
    await watch.round();
    assert.deepEqual(changes.splice(0), lane.reports);
    await rest();
    assert.deepEqual([changes, told], [[], []]);
    if (lane.arrives) return;

    // 4.
    fs.writeFileSync(edited, "written while the new watch listened\n");
    deliverWatchEvent(recorder.watchers, edited, "change");
    await topology.whenIdle();
    assert.ok(changes.splice(0).length !== 0, "the new watch hears nothing");
    await watch.end();
    assert.deepEqual(told, ["ended"]);
    assert.deepEqual(await watch.round(), [1_000]);
    await rest();
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed topology waits");
  }
}

/** Take the directory of a closed watch away for a while. */
async function waitForDirectory(): Promise<void> {
  const lane = LANES[0]!;
  const watch = await open(lane.platform, lane.watches);
  const { changes, places, state, topology } = watch;
  const sources = path.dirname(places.main);
  const away = `${sources}-away`;
  try {
    // 5.
    state.refusing = true;
    await watch.end();
    await watch.round();
    fs.renameSync(sources, away);
    state.attempts = 0;
    for (const _ of [1, 2]) assert.notDeepEqual(await watch.round(), []);
    assert.equal(state.attempts, 0, "a missing directory was asked for");
    fs.renameSync(away, sources);
    fs.writeFileSync(places.main, "written while nothing listened\n");
    state.refusing = false;
    changes.length = 0;
    await watch.round();
    assert.equal(state.attempts, 1);
    assert.deepEqual(changes, lane.reports);
  } finally {
    topology.close();
  }
}
