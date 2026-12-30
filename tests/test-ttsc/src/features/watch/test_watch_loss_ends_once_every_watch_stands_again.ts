import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import { SharedWatchTopologyThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/SharedWatchTopologyThread";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { openWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/openWatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a loss of coverage lasts while any wanted watch is missing and ends
 * after one whole load once every watch stands again (samchon/ttsc#3642).
 *
 * Ending it early hides an edit that nobody heard. Never ending it loads the
 * whole Program for every later edit of the session.
 *
 * 1. Refuse one lane while the topology registers: the loss reaches the launcher,
 *    and the next batch asks for everything.
 * 2. Report another build while the lane is still refused: the next batch still
 *    asks for everything. So it does after a build that tells nothing of its
 *    imports.
 * 3. Deliver what is queued before a batch, as the loop does. The topology
 *    compares every input, so the batch names only its edit, and an edit that
 *    the refused lane never told is announced first. The batch after it asks
 *    for everything again. A lane that cannot be compared keeps its loss
 *    (samchon/ttsc#3905).
 * 4. Accept the lane and report again. The batch taken next asks for everything
 *    once more, and the one after it names only its edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology registers its lanes, the real thread protocol carries each error and each answer, and the accumulator returns what the next builds are told.
 * @evidence contracts/testing.md#independent-expectations Which lane selects execution is authored per row. An edit made while a lane was closed was told to nobody, so exactly one whole load has to follow the repair. The row writes the edit of the refused lane itself and knows which input has to be announced.
 * @evidence contracts/testing.md#distinguishing-cases A source directory, a member's own watch, a plugin source, a project input, the place and the lookup of an unresolved import and a listing fail apart. Only the plugin asks for another execution. The import's places are asked for and opened after the report was answered, so their loss ends one build later and outlasts a build that names no import. The four lanes of files are compared for one batch each, and so is the place, which is known while its watch is refused. A refused lookup or listing leaves nothing to compare with.
 * @evidence contracts/testing.md#execution-ownership An in-process endpoint serves the real protocol with supplied subscriptions, listings and lookups. No native watch, compiler, host or thread runs.
 */
export async function test_watch_loss_ends_once_every_watch_stands_again(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const lane of LANES)
    await failures.rowAsync(lane.name, () => verify(lane));
  failures.throwIfFailed("a watch kept or dropped a loss wrongly");
}

interface Lane {
  name: string;
  /** The system whose rules the watches follow. */
  platform: "darwin" | "linux";
  /** Which registration or listing the row refuses. */
  refuses: (places: Places, asked: Asked) => boolean;
  /** Whether what was lost selects the execution. */
  reload?: true;
  /** Whether the build reports an import it could not resolve. */
  unresolved?: true;
  /** Whether the builds report no Program, so each refresh lists it. */
  lists?: true;
  /** A file of the lane, and the input that tells its edit; none otherwise. */
  compares?: (places: Places) => { edited: string; input: string };
}

interface Places {
  cwd: string;
  main: string;
  plugin: string;
  schema: string;
  vendor: string;
}

type Asked =
  | { kind: "directory"; location: string; recursive: boolean }
  | { kind: "file"; location: string }
  | { kind: "listing" }
  | { kind: "lookup" };

const LANES: readonly Lane[] = [
  {
    name: "a source directory",
    platform: "linux",
    refuses: ({ main }, asked) =>
      asked.kind === "directory" &&
      !asked.recursive &&
      asked.location === path.dirname(main),
    compares: ({ main }) => ({ edited: main, input: main }),
  },
  {
    name: "a member's own watch",
    platform: "darwin",
    refuses: ({ main }, asked) =>
      asked.kind === "file" && asked.location === main,
    compares: ({ main }) => ({ edited: main, input: main }),
  },
  {
    name: "a plugin source",
    platform: "linux",
    refuses: ({ plugin }, asked) =>
      asked.kind === "directory" && asked.location === plugin,
    reload: true,
    compares: ({ plugin }) => ({
      edited: path.join(plugin, "main.go"),
      input: plugin,
    }),
  },
  {
    name: "a project input",
    platform: "linux",
    refuses: ({ cwd }, asked) =>
      asked.kind === "directory" && asked.recursive && asked.location === cwd,
    compares: ({ schema }) => ({ edited: schema, input: schema }),
  },
  {
    name: "the place of an unresolved import",
    platform: "linux",
    refuses: ({ vendor }, asked) =>
      asked.kind === "directory" && asked.location === vendor,
    unresolved: true,
    compares: ({ vendor }) => {
      const missing = path.join(vendor, "missing.ts");
      return { edited: missing, input: missing };
    },
  },
  {
    name: "the lookup of an unresolved import",
    platform: "linux",
    refuses: (_, asked) => asked.kind === "lookup",
    unresolved: true,
  },
  {
    name: "a listing",
    platform: "linux",
    refuses: (_, asked) => asked.kind === "listing",
    lists: true,
  },
];

async function verify(lane: Lane): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-loss-"));
  const cwd = path.join(root, "project");
  const places: Places = {
    cwd,
    main: path.join(cwd, "src", "main.ts"),
    plugin: path.join(root, "plugin"),
    schema: path.join(cwd, "rules", "schema.json"),
    vendor: path.join(cwd, "vendor"),
  };
  const { main, plugin, schema, vendor } = places;
  const tsconfig = path.join(cwd, "tsconfig.json");
  for (const directory of [
    path.dirname(main),
    path.dirname(schema),
    plugin,
    vendor,
  ])
    fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(schema, "{}\n");
  fs.writeFileSync(tsconfig, '{"files":["src/main.ts"]}');
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(path.join(plugin, "main.go"), "package main\n");

  let refusing = true;
  const ask = (asked: Asked): void => {
    if (refusing && lane.refuses(places, asked)) throw new Error("refused");
  };
  const list = (): string[] => {
    ask({ kind: "listing" });
    return [main];
  };
  const recorded = recordWatchers(watchDirectoryThroughFsWatch);
  const create: Parameters<typeof openWatchTopology>[2] = (
    options,
    callbacks,
  ) =>
    new WatchTopology(
      options,
      callbacks,
      (location, recursive, listener) => {
        ask({ kind: "directory", location, recursive });
        return recorded.openDirectoryWatch(location, recursive, listener);
      },
      ((location: string, ...rest: [fs.WatchOptions, () => void]) => {
        ask({ kind: "file", location });
        return recorded.openFileWatch(location, ...rest);
      }) as typeof recorded.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      undefined,
      async () => list(),
      async () => {
        ask({ kind: "lookup" });
        return {
          files: [],
          places: [{ kind: "file", path: path.join(vendor, "missing.ts") }],
        };
      },
      { platform: lane.platform, streams: () => false },
    );
  const thread = new EventEmitter();
  const shared = new SharedWatchTopologyThread(
    () =>
      Object.assign(thread, {
        postMessage(opening: WatchTopologyWorkerProtocol.Opening) {
          if ("retire" in opening) thread.emit("exit", 0);
          else openWatchTopology(opening.options, opening.port, create);
        },
      }) as unknown as Worker,
  );

  const pending = new PendingResidentCheckWatchChanges();
  const losses: (true | undefined)[] = [];
  const lose = (reload?: true): void => {
    losses.push(reload);
    pending.lose(reload);
  };
  const heard: (string | undefined)[] = [];
  const watch = new AsyncWatchTopology(
    { cwd, files: [], projectRoot: cwd, tsconfig },
    {
      mayMissChanges: () => pending.lost,
      onCompared: (reached) => pending.compare(reached),
      onCovered: () => pending.regain(),
      onError: (_location, _error, reload) => lose(reload),
      onFailure: (error) => {
        throw error;
      },
      // Only the edits this row makes count below.
      onInputChange: ({ path: input }) => heard.push(input),
      onProjectInputWatchUnavailable: () => lose(),
      onTopologyChange: () => undefined,
    },
    shared.connect,
  );
  /**
   * Hand over what a build reported, as the watch loop does.
   *
   * @param imports Whether the build told which imports it left unresolved.
   */
  const report = async (imports = true): Promise<void> => {
    try {
      await watch.refresh(
        true,
        lane.lists ? undefined : [main],
        watch.membershipRevision,
      );
    } catch {
      lose();
    }
    if (imports)
      await watch.followUnresolvedImports(
        lane.unresolved
          ? [
              {
                category: "error",
                code: 2307,
                file: main,
                messageText: "Cannot find module '../vendor/missing'.",
              },
            ]
          : [],
      );
    await watch.whenIdle();
  };
  /** What the next build is told after one edit. */
  const edited = () => {
    pending.push({ kind: "compiler", path: main });
    return pending.take();
  };
  const everything = lane.reload
    ? { reload: true }
    : { changed: [main], invalidate: true };
  const ordinary = { changed: [main], complete: true };

  try {
    // 1. The loop registers first and leaves the members to its first build, so
    // no publication of that build has to list them.
    await watch.refresh(false, undefined, undefined, "reportFollows");
    await watch.setExtraInputs([plugin]);
    await watch.setProjectInputs({
      files: [schema],
      globs: [],
      root: cwd,
    });
    await report();
    assert.notEqual(losses.length, 0, "the refusal reached nobody");
    assert.ok(losses.every((reload) => reload === lane.reload));
    assert.deepEqual(edited(), everything);

    // 2.
    await report();
    assert.deepEqual(edited(), everything);
    assert.deepEqual(edited(), everything, "a refused lane heard nothing");
    await report(false);
    assert.deepEqual(edited(), everything);
    assert.deepEqual(edited(), everything, "a silent build ended the loss");

    // 3.
    const compared = lane.compares?.(places);
    const answered = compared === undefined ? everything : ordinary;
    await watch.flushNotifications();
    assert.deepEqual(edited(), answered);
    assert.deepEqual(edited(), everything, "one answer covered two batches");
    if (compared !== undefined) {
      heard.length = 0;
      await watch.flushNotifications();
      assert.deepEqual(heard, [], "a comparison told what did not move");
      fs.writeFileSync(compared.edited, "written while nothing listened\n");
      await watch.flushNotifications();
      assert.deepEqual(heard, [compared.input], "the edit reached nobody");
      assert.deepEqual(edited(), answered);
    }

    // 4.
    refusing = false;
    if (lane.unresolved) {
      // The builds go on reporting the import, so its file must not stand.
      if (compared !== undefined) fs.rmSync(compared.edited);
      await report();
      assert.deepEqual(edited(), everything);
    }
    const told = losses.length;
    await report();
    assert.equal(losses.length, told, "an accepted lane was reported again");
    assert.deepEqual(edited(), everything, "an unheard edit was left out");
    assert.deepEqual(
      edited(),
      ordinary,
      "a watch that stands again kept its loss",
    );
  } finally {
    await watch.close();
  }
  assert.ok(recorded.watchers.every((watcher) => !watcher.active));
}
