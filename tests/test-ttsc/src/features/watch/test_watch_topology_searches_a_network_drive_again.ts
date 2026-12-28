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
 * Verifies a watch on a network drive that lost names finds an edit although
 * the system still answers the former size and time (samchon/ttsc#3802).
 *
 * Windows keeps such an answer for ten seconds. The search that follows the
 * loss then sees nothing, and no event would ask again.
 *
 * 1. Edit a source by name on a local disk and on a network drive: both report it
 *    with the same reads, and nothing waits.
 * 2. Edit a source and a declared input, and lose their names. On the disk both
 *    are found at once and nothing waits. On the drive the old answers hide
 *    them and one search waits for eleven seconds.
 * 3. Let the answers expire and the time pass: both edits are reported, only they
 *    are read, and nothing waits any more.
 * 4. Lose names twice in a row: one search waits. Lose them again just as it
 *    begins: another one waits. Close the watch: none does.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case observes what it reports, looks up, reads and waits for.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit and supplies the old answers, so it knows what each search can see. Microsoft documents the ten seconds.
 * @evidence contracts/testing.md#distinguishing-cases The same steps run on both kinds of place. A search that asks once misses both edits on the drive, one that always asks twice waits on the disk, and one that reads everything reads the unmoved source.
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
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "main.ts": "export const a = 1;\n",
    "notes.txt": "one\n",
    "peer.ts": "export {};\n",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["*.ts"],
    }),
  });
  /** What the system goes on answering for a file, by name. */
  const old = new Map<string, fs.BigIntStats | undefined>();
  let looks: string[] = [];
  let reads: string[] = [];
  const changes: string[] = [];
  const stat = (file: string): fs.BigIntStats | undefined => {
    const name = path.basename(file);
    looks.push(name);
    return old.has(name) ? old.get(name) : WatchFileSnapshot.stat(file);
  };
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const backend = {
    network: () => network,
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
      onMembershipCandidates: async () => "same",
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
    async () => ({ files: [], places: [] }),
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
    await settled();
    assert.deepEqual(expireAllTimers(), [], "a watch that lost nothing waits");

    // 1.
    fs.writeFileSync(main, "export const a = 22;\n");
    deliverWatchEvent(recorder.watchers, main, "change");
    const named = await settled();
    assert.deepEqual(named.changes, ["compiler main.ts"]);
    assert.deepEqual(expireAllTimers(), [], "an edit told by name waits");

    // 2.
    if (network)
      for (const file of [main, notes])
        old.set(path.basename(file), WatchFileSnapshot.stat(file));
    fs.writeFileSync(main, "export const a = 333;\n");
    fs.writeFileSync(notes, "two and more\n");
    lose();
    assert.deepEqual(await settled(), network ? nothing : found);

    // 3.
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
    if (network) {
      // Names are lost in the very turn of the second search.
      assert.deepEqual(expireAllTimers(), [11_000]);
      lose();
      assert.deepEqual(await settled(), nothing);
      assert.deepEqual(expireAllTimers(), [11_000]);
      assert.deepEqual(await settled(), nothing);
      lose();
      await settled();
    }
    return { named };
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed watch waits");
  }
}
