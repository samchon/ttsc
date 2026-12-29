import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/** How far the clock of the server is behind. */
const BEHIND_MS = 10_000;
/** The age of what stood in the project long before the build. */
const STANDING_MS = 2 * 24 * 60 * 60 * 1_000;

/**
 * Verifies a file written after a build began is found on a network drive whose
 * server is behind this computer (samchon/ttsc#3824).
 *
 * Its time then lies before the build, so a search for lost names took it for
 * something the build had read. The new file stayed out of the watch until
 * another event came.
 *
 * 1. Open a watch on a local disk and on a network drive whose server is ten
 *    seconds behind. Write a new source, and a file that an import waits for,
 *    and lose their names. Both watches ask about the one, report the other and
 *    look at the same entries. Neither asks about a source that stood there for
 *    days.
 * 2. Report a build that began after both files. Lose the names again: nobody is
 *    asked, since that build read them.
 * 3. After it opened, no watch asks the system where a directory lies.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology searches a real project. The case observes what it asks, reports and looks at.
 * @evidence contracts/testing.md#independent-expectations The case writes each file at a known point of the watch and sets the difference between the clocks, so it knows what the build cannot have read.
 * @evidence contracts/testing.md#distinguishing-cases The same steps run on both places. A topology that compares the server's times asks nothing on the drive in step 1, and one that counts every entry of a drive as changed asks about the old source or asks again in step 2.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and supplied times. It ends the timers itself and starts no process.
 */
export async function test_watch_topology_hears_a_drive_whose_clock_is_behind(): Promise<void> {
  const [disk, drive] = [await watch(false), await watch(true)];
  assert.notEqual(disk.looks.length, 0);
  assert.deepEqual(drive.looks, disk.looks, "one place costs more lookups");
}

/** Take one project through every step, on a disk or on a network drive. */
async function watch(network: boolean): Promise<{ looks: string[] }> {
  const place = network ? "drive" : "disk";
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-clock-"),
  );
  const main = path.join(root, "main.ts");
  const beside = path.join(root, "beside.ts");
  const standing = {
    "main.ts": "import './beside';\n",
    "old.ts": "export {};\n",
    "package.json": "{}",
    "tsconfig.json": JSON.stringify({
      exclude: ["old.ts"],
      include: ["*.ts"],
    }),
  };
  TestProject.writeFiles(root, standing);

  /** The metadata as the place tells it, by the clock it has. */
  const told = (location: string, stats: fs.BigIntStats): fs.BigIntStats => {
    const age = BigInt(
      (path.basename(location) in standing ? STANDING_MS : 0) +
        (network ? BEHIND_MS : 0),
    );
    return Object.create(stats, {
      ctimeNs: { value: stats.ctimeNs - age * 1_000_000n },
      mtimeNs: { value: stats.mtimeNs - age * 1_000_000n },
    }) as fs.BigIntStats;
  };
  let looks: string[] = [];
  const asked: string[] = [];
  const changes: string[] = [];
  let questions = 0;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const members = [main];
  const startedAt = Date.now();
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
      entries: {
        lstat: async (file, options) => {
          looks.push(path.relative(root, file));
          return told(file, await fs.promises.lstat(file, options));
        },
        readdir: (directory, options) =>
          fs.promises.readdir(directory, options),
      },
      entryChangedAt: (file) => {
        const stats = fs.lstatSync(file, {
          bigint: true,
          throwIfNoEntry: false,
        });
        return WatchFileSnapshot.changedAt(stats && told(file, stats));
      },
    },
    async () => members,
    async () => ({ files: [], places: [{ kind: "file", path: beside }] }),
    {
      network: () => {
        ++questions;
        return network;
      },
      platform: "linux",
      streams: () => false,
    },
  );
  /** Settle everything that waits, and forget what it told. */
  const rest = async (): Promise<void> => {
    do await topology.whenIdle();
    while (expireAllTimers().length !== 0);
    looks = [];
    asked.length = 0;
    changes.length = 0;
  };
  /** Every open watch tells that something changed, and not what. */
  const lose = async (): Promise<void> => {
    for (const watcher of [...recorder.watchers])
      if (watcher.active) watcher.listener("rename", null);
    await topology.whenIdle();
  };
  try {
    topology.refresh(false, members, undefined, startedAt);
    topology.followUnresolvedImports("./beside");
    await rest();
    questions = 0;

    // 1.
    fs.writeFileSync(path.join(root, "fresh.ts"), "export {};\n");
    fs.writeFileSync(beside, "export {};\n");
    await lose();
    assert.deepEqual(
      { asked, changes },
      { asked: ["fresh.ts"], changes: ["compiler beside.ts"] },
      place,
    );
    // Copied, since the later look of a network drive still adds to the list.
    const first = [...looks].sort();

    // 2.
    await rest();
    topology.refresh(false, members, undefined, Date.now() + 60_000);
    await rest();
    await lose();
    assert.deepEqual(asked, [], `${place}: the build had read them`);

    // 3.
    assert.equal(questions, 0, `${place}: the system was asked again`);
    return { looks: first };
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed watch waits");
  }
}
