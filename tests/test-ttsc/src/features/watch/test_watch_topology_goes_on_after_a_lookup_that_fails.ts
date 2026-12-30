import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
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
 * Verifies a watch tells a lookup that fails and goes on, wherever it decides
 * on its own (samchon/ttsc#3803).
 *
 * A drive that is gone can fail any lookup. A timer, a later turn and an event
 * of the system have no caller that could catch it, so a thrown failure ended
 * the whole watch.
 *
 * 1. Look at two files of a network drive once more, and let the first fail. It is
 *    told, and the second one still reports its edit.
 * 2. End a watch, and let the next attempt to open it fail. It is told, the delay
 *    grows, and the attempt after it opens the watch and reports the edit.
 * 3. Let one of two sources named in the same turn fail: the other is reported.
 * 4. Fail the lookups of a named input: the failure is told, and the next event of
 *    the input reports its edit.
 * 5. Let the listing of a plugin source fail: the failure and the edit are told,
 *    and so is the edit after it.
 * 6. Take the directory of a declared input away, and let the search for its new
 *    watch fail. Once the directory is back, its edit is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides over real files. The case observes what it tells its owner and which files it looks at.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit and names the lookup that fails, so it knows what can still be found.
 * @evidence contracts/testing.md#distinguishing-cases Each row fails in a callback of another owner. An escaped failure ends the row, one that is swallowed is not told, and one that ends its whole group hides the edit beside it.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and supplied lookups. It ends the timers itself and starts no process.
 */
export async function test_watch_topology_goes_on_after_a_lookup_that_fails(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("a second look", secondLook);
  await failures.rowAsync("an attempt to open a watch", attempt);
  await failures.rowAsync("one of two sources", oneOfTwo);
  await failures.rowAsync("a named input", namedInput);
  await failures.rowAsync("a plugin source", pluginSource);
  await failures.rowAsync("a directory that went", directoryGone);
  failures.throwIfFailed("a failed lookup ended more than itself");
}

/** Open the watches of one project whose lookups the row can let fail. */
async function open(backend: {
  network?: boolean;
  platform: "darwin" | "linux";
}) {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-fail-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  TestProject.writeFiles(root, {
    "plugin/main.go": "package main\n",
    "project/src/one.ts": "export {};\n",
    "project/src/two.ts": "export {};\n",
    "project/tsconfig.json": '{"files":["src/one.ts","src/two.ts"]}',
    "rules/schema.json": "{}\n",
  });
  const cwd = at("project");
  const one = at("project/src/one.ts");
  const two = at("project/src/two.ts");
  const members = [one, two];
  const state = {
    /** How many decisions from now on fail at their start. */
    failing: 0,
    /** The file or directory that cannot be read. */
    lost: undefined as string | undefined,
    refusing: false,
  };
  const refuse = (location: string): void => {
    if (location === state.lost) throw new Error("the drive is gone");
  };
  const looks: string[] = [];
  const changes: string[] = [];
  const told: string[] = [];
  /** Ends the watch of a location, as the system does. */
  const ends = new Map<string, (error: Error) => void>();
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd, files: [], projectRoot: cwd, tsconfig: at("project/tsconfig.json") },
    {
      onError: (_location, error) => told.push((error as Error).message),
      onInputChange: ({ kind, path: file }) =>
        changes.push(`${kind} ${file && path.basename(file)}`),
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) => {
      if (state.refusing) throw new Error("refused");
      const watcher = recorder.openDirectoryWatch(
        location,
        recursive,
        listener,
      );
      return {
        close: () => watcher.close(),
        on: (_event, report) => ends.set(location, report),
      };
    },
    recorder.openFileWatch,
    ((location: fs.PathLike, options: { withFileTypes: true }) => {
      refuse(String(location));
      return fs.readdirSync(location, options);
    }) as typeof fs.readdirSync,
    () => members,
    (operations) => {
      if (state.failing > 0) {
        --state.failing;
        throw new Error("the drive is gone");
      }
      return createCaseSensitivityObservations(operations);
    },
    {
      ...WatchFileSnapshot,
      read: (file) => {
        refuse(file);
        return WatchFileSnapshot.read(file);
      },
      stat: (file) => {
        looks.push(path.basename(file));
        refuse(file);
        return WatchFileSnapshot.stat(file);
      },
    },
    async () => members,
    undefined,
    {
      network: () => backend.network === true,
      platform: backend.platform,
      streams: () => false,
    },
  );
  topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
  topology.setExtraInputs([at("plugin")]);
  topology.setProjectInputs({
    files: [at("rules/schema.json")],
    globs: [],
    root: cwd,
  });
  await topology.whenIdle();
  assert.deepEqual([changes, told], [[], []]);
  return {
    at,
    changes,
    end: (location: string, message: string): void => {
      const report = ends.get(location);
      assert.ok(report, `nothing watches ${location}`);
      report(new Error(message));
    },
    looks,
    one,
    state,
    /** Write a file and let its watches name it. */
    tell: (file: string, text: string): void => {
      fs.writeFileSync(file, text);
      deliverWatchEvent(recorder.watchers, file, "change");
    },
    told,
    topology,
    two,
  };
}

async function secondLook(): Promise<void> {
  const watch = await open({ network: true, platform: "darwin" });
  const { changes, looks, one, state, told, topology, two } = watch;
  try {
    // 1.
    fs.writeFileSync(two, "export const unheard = 1;\n");
    looks.length = 0;
    state.lost = one;
    assert.ok(expireAllTimers().includes(11_000));
    state.lost = undefined;
    assert.deepEqual(told, ["the drive is gone"]);
    const members = new Set(looks.filter((name) => name.endsWith(".ts")));
    assert.deepEqual([...members], ["one.ts", "two.ts"]);
    assert.deepEqual(changes, ["compiler two.ts"]);
  } finally {
    topology.close();
  }
}

async function attempt(): Promise<void> {
  const watch = await open({ platform: "linux" });
  const { changes, one, state, told, topology } = watch;
  try {
    // 2.
    state.refusing = true;
    watch.end(path.dirname(one), "ended");
    await topology.whenIdle();
    assert.deepEqual(told.splice(0).sort(), ["ended", "refused"]);
    state.failing = 1;
    assert.deepEqual(expireAllTimers(), [1_000]);
    assert.deepEqual(told.splice(0), ["the drive is gone"]);
    await topology.whenIdle();
    state.refusing = false;
    fs.writeFileSync(one, "export const unheard = 1;\n");
    assert.deepEqual(expireAllTimers(), [2_000]);
    await topology.whenIdle();
    assert.deepEqual([changes, told], [["compiler one.ts"], []]);
  } finally {
    topology.close();
  }
}

async function oneOfTwo(): Promise<void> {
  const watch = await open({ platform: "linux" });
  const { changes, one, state, told, topology, two } = watch;
  try {
    // 3.
    state.lost = one;
    watch.tell(one, "export const hidden = 1;\n");
    watch.tell(two, "export const heard = 1;\n");
    await topology.whenIdle();
    assert.deepEqual(
      [changes, told],
      [["compiler two.ts"], ["the drive is gone"]],
    );
  } finally {
    topology.close();
  }
}

async function namedInput(): Promise<void> {
  const watch = await open({ platform: "linux" });
  const { at, changes, state, told, topology } = watch;
  try {
    // 4.
    state.failing = 1;
    watch.tell(at("rules/schema.json"), '{"a":1}\n');
    await topology.whenIdle();
    assert.deepEqual([changes, told], [[], ["the drive is gone"]]);
    watch.tell(at("rules/schema.json"), '{"ab":12}\n');
    await topology.whenIdle();
    assert.deepEqual([changes, told.length], [["project schema.json"], 1]);
  } finally {
    topology.close();
  }
}

async function pluginSource(): Promise<void> {
  const watch = await open({ platform: "linux" });
  const { at, changes, state, told, topology } = watch;
  try {
    // 5.
    state.lost = at("plugin");
    watch.tell(at("plugin/main.go"), "package first\n");
    await topology.whenIdle();
    assert.deepEqual(told, ["the drive is gone"]);
    assert.deepEqual(changes.splice(0), ["plugin main.go"]);
    state.lost = undefined;
    watch.tell(at("plugin/main.go"), "package second\n");
    await topology.whenIdle();
    assert.deepEqual([changes, told.length], [["plugin main.go"], 1]);
  } finally {
    topology.close();
  }
}

async function directoryGone(): Promise<void> {
  const watch = await open({ platform: "linux" });
  const { at, changes, state, told, topology } = watch;
  try {
    // 6.
    fs.renameSync(at("rules"), at("away"));
    state.failing = 1;
    watch.end(at("rules"), "ended");
    await topology.whenIdle();
    assert.deepEqual(told, ["the drive is gone"]);
    fs.renameSync(at("away"), at("rules"));
    fs.writeFileSync(at("rules/schema.json"), '{"back":true}\n');
    changes.length = 0;
    for (let left = 4; expireAllTimers().length !== 0; ) {
      await topology.whenIdle();
      assert.notEqual(--left, 0, "the attempts go on with every watch open");
    }
    assert.ok(changes.includes("project schema.json"), String(changes));
    assert.equal(told.length, 1);
  } finally {
    topology.close();
  }
}
