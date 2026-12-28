import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/**
 * Verifies a watch on a network drive looks a second time where the system can
 * still answer the former state (samchon/ttsc#3802).
 *
 * Windows keeps such an answer for ten seconds. A first look then sees nothing,
 * and no event would ask again.
 *
 * 1. Open a watch on a local disk and on a network drive. Only the drive is
 *    searched once more, which reads nothing when nothing moved.
 * 2. Edit a source by name: both report it with the same reads, and nothing waits.
 * 3. Edit a source and a declared input, and lose their names. On the disk both
 *    are found at once and nothing waits. On the drive the old answers hide
 *    them, and the second search finds them and reads only them.
 * 4. Lose names twice in a row, and again just as a second search begins: each
 *    loss is searched twice.
 * 5. Lose the names of a directory where a missing import would appear, once
 *    beside the sources and once without any. The build looked for the file
 *    later than it was written, and only the second search is shown it.
 * 6. Name a source, a declared input, a plugin source, a missing import and a new
 *    source before the answer shows any change. On the drive each is asked
 *    again by itself and found. A log file and an output are not asked again.
 * 7. Close the watch while a search waits: none does any more.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case observes what it reports, looks up, reads and waits for.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit and decides when an answer shows it, so it knows what each look can see. Microsoft documents the ten seconds.
 * @evidence contracts/testing.md#distinguishing-cases The same steps run on both kinds of place. A topology that looks once misses every hidden edit on the drive, one that always looks twice waits on the disk, and one that reads everything reads the unmoved source.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and supplied lookups. It ends the timer itself and starts no process.
 */
export async function test_watch_topology_searches_a_network_drive_again(): Promise<void> {
  const [disk, drive] = [await watch(false), await watch(true)];
  assert.deepEqual(disk.named, drive.named, "an edit told by name costs alike");
}

/** Take one project through every step, on a disk or on a network drive. */
async function watch(network: boolean) {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-net-"));
  const main = path.join(root, "main.ts");
  const peer = path.join(root, "peer.ts");
  const notes = path.join(root, "notes.txt");
  const beside = path.join(root, "beside.ts");
  const missing = path.join(root, "vendor", "missing.ts");
  const other = path.join(root, "vendor", "other.ts");
  const late = path.join(root, "late.ts");
  const plugin = path.join(root, "tools", "plugin");
  const go = path.join(plugin, "main.go");
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "main.ts": "export const a = 1;\n",
    "notes.txt": "one\n",
    "peer.ts": "export {};\n",
    "tools/plugin/main.go": "package main\n",
    "tsconfig.json": JSON.stringify({
      include: ["*.ts"],
    }),
  });
  fs.mkdirSync(path.dirname(missing));
  /** What the system goes on answering for a file, by name. */
  const old = new Map<string, fs.BigIntStats | undefined>();
  let looks: string[] = [];
  let reads: string[] = [];
  const changes: string[] = [];
  /** The files the host is asked about, by name. */
  const asked: string[] = [];
  let questions = 0;
  const stat = (file: string): fs.BigIntStats | undefined => {
    const name = path.basename(file);
    looks.push(name);
    return old.has(name) ? old.get(name) : WatchFileSnapshot.stat(file);
  };
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const backend = {
    network: () => {
      ++questions;
      return network;
    },
    platform: "linux" as const,
    streams: () => false,
  };
  const members = [main, peer];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: ({ kind, path: file }) =>
        changes.push(`${kind} ${file && path.basename(file)}`),
      onMembershipCandidates: async (files) => {
        asked.push(...files.map((file) => path.basename(file)));
        return "same";
      },
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    undefined,
    {
      ...WatchFileSnapshot,
      read: (file) => {
        reads.push(path.basename(file));
        return WatchFileSnapshot.read(file);
      },
      readAsync: (file) => {
        reads.push(path.basename(file));
        return WatchFileSnapshot.readAsync(file);
      },
      stat,
      statAsync: async (file) => stat(file),
    },
    async () => members,
    async () => ({
      files: [],
      places: [
        { kind: "file", path: beside },
        { kind: "file", path: missing },
        { kind: "file", path: other },
      ],
    }),
    backend,
  );
  /** What happened since the last call, once the topology is idle. */
  const settled = async () => {
    await topology.whenIdle();
    const seen = {
      changes: changes.splice(0).sort(),
      looks: looks.filter((name) => ["main.ts", "peer.ts"].includes(name)),
      reads: reads.filter((name) => name !== "tsconfig.json").sort(),
    };
    looks = [];
    reads = [];
    seen.looks.sort();
    return seen;
  };
  /** Let the ten seconds pass until nothing waits, and settle after each. */
  const pass = async () => {
    const seen = { changes: [] as string[], periods: [] as number[] };
    const reads: string[] = [];
    for (;;) {
      const periods = expireAllTimers();
      if (periods.length === 0) return { ...seen, reads };
      seen.periods.push(...periods);
      const { changes, reads: read } = await settled();
      seen.changes.push(...changes);
      reads.push(...read);
    }
  };
  /** Every open watch tells that something changed, and not what. */
  const lose = (): void => {
    for (const watcher of [...recorder.watchers])
      if (watcher.active) watcher.listener("rename", null);
  };
  const found = {
    changes: ["compiler main.ts", "project notes.txt"],
    looks: ["main.ts", "peer.ts"],
    reads: ["main.ts", "notes.txt"],
  };
  const nothing = { changes: [], looks: ["main.ts", "peer.ts"], reads: [] };
  try {
    topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
    topology.setProjectInputs({ files: [notes], globs: [], root });
    topology.followUnresolvedImports("./vendor/missing");
    topology.setExtraInputs([plugin]);
    await settled();

    // 1.
    const opened = await pass();
    assert.equal(
      opened.periods.length !== 0,
      network,
      "a watch that opened is looked at again where, and only where, an answer can be old",
    );
    assert.ok(opened.periods.every((period) => period === 11_000));
    assert.deepEqual([opened.changes, opened.reads], [[], []]);
    questions = 0;

    // 2.
    fs.writeFileSync(main, "export const a = 22;\n");
    deliverWatchEvent(recorder.watchers, main, "change");
    const named = await settled();
    assert.deepEqual(named.changes, ["compiler main.ts"]);
    assert.deepEqual(expireAllTimers(), [], "an edit told by name waits");

    // 3.
    if (network)
      for (const file of [main, notes])
        old.set(path.basename(file), WatchFileSnapshot.stat(file));
    fs.writeFileSync(main, "export const a = 333;\n");
    fs.writeFileSync(notes, "two and more\n");
    lose();
    assert.deepEqual(await settled(), network ? nothing : found);

    old.clear();
    assert.deepEqual(
      expireAllTimers(),
      network ? [11_000] : [],
      "a loss of names asks again where, and only where, an answer can be old",
    );
    if (network) assert.deepEqual(await settled(), found);
    assert.deepEqual(expireAllTimers(), [], "the second search is the last");

    // 4.
    for (const _ of [1, 2]) {
      lose();
      assert.deepEqual(await settled(), nothing);
    }
    // Names are lost in the very turn of the second search.
    assert.equal(expireAllTimers().length !== 0, network);
    lose();
    await settled();
    const twice = await pass();
    assert.equal(twice.periods.length !== 0, network);
    assert.deepEqual([twice.changes, twice.reads], [[], []]);

    // 5.
    for (const file of [beside, missing]) {
      const name = path.basename(file);
      const places = recorder.watchers.filter(
        ({ active, location }) => active && location === path.dirname(file),
      );
      assert.notEqual(places.length, 0, `nothing hears ${name}`);
      for (const place of places) place.listener("rename", null);
      assert.deepEqual((await settled()).changes, [], name);
      // Nothing tells of it, as where the first answer was old.
      if (network) fs.writeFileSync(file, "export {};\n");
      assert.deepEqual(expireAllTimers(), network ? [11_000] : [], name);
      assert.deepEqual(
        (await settled()).changes,
        network ? [`compiler ${name}`] : [],
      );
    }

    // 6.
    for (const [file, event, change] of [
      [main, "change", "compiler main.ts"],
      [notes, "change", "project notes.txt"],
      [go, "change", "plugin plugin"],
      [other, "rename", "compiler other.ts"],
      [late, "rename", undefined],
    ] as const) {
      const name = path.basename(file);
      deliverWatchEvent(recorder.watchers, file, event);
      assert.deepEqual((await settled()).changes, [], name);
      asked.length = 0;
      if (network) fs.writeFileSync(file, `// ${name} was written before\n`);
      const again = await pass();
      assert.deepEqual(
        [again.changes, asked.splice(0), again.periods],
        network
          ? [
              change === undefined ? [] : [change],
              change === undefined ? [name] : [],
              [11_000],
            ]
          : [[], [], []],
        name,
      );
    }
    for (const name of ["build.log", "main.js"])
      deliverWatchEvent(recorder.watchers, path.join(root, name), "rename");
    await settled();
    assert.deepEqual(expireAllTimers(), [], "a name nothing reads waits");
    assert.equal(questions, 0, "an event asks where its watch lies");

    // 7.
    lose();
    await settled();
    return { named };
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed watch waits");
  }
}
