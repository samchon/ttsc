import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a directory watch that lost its names reads only the members whose
 * metadata moved, at any Program size (samchon/ttsc#2147).
 *
 * One overflowed watch buffer read every tracked file's bytes and listed the
 * Program, while the thread that empties the buffer waited.
 *
 * 1. With 10 and with 200 members, deliver an event without a name after no
 *    change, after one edit, and after a same-size edit that restored the
 *    modification time: only the edited file is read, and nothing is listed.
 * 2. Replace a member by a rename and delete another one: both are reported.
 * 3. Hold the scan, lose names twice more and edit a member with a named event:
 *    the named edit is reported meanwhile, and one more scan follows.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology recovers authored gaps over real files; its metadata reads, content reads, listings and reports are observed.
 * @evidence contracts/testing.md#independent-expectations The test makes each change, so the one file to read and to report is known before the gap.
 * @evidence contracts/testing.md#distinguishing-cases Two Program sizes separate per-change from per-member reads; no change, an edit, a restored time, a replacement, a deletion and gaps during a scan are separate steps.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects, recorded watchers and counted reads, which forward to the native ones; no compiler or OS subscription starts.
 */
export async function test_watch_topology_reads_only_what_moved_after_a_directory_gap(): Promise<void> {
  for (const size of [10, 200]) await recover(size);
}

async function recover(size: number): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-gap-reads-"),
  );
  const source = path.join(root, "src");
  fs.mkdirSync(source);
  const past = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  const files = Array.from({ length: size }, (_, index) => {
    const file = path.join(source, `file${index}.ts`);
    fs.writeFileSync(file, `export const value${index} = 1;\n`);
    fs.utimesSync(file, past, past);
    return file;
  });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );

  let listings = 0;
  let stats = 0;
  let hold: Promise<void> | undefined;
  const reads: string[] = [];
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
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
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      listings++;
      return files;
    },
    undefined,
    {
      ...WatchFileSnapshot,
      read: (location) => {
        reads.push(location);
        return WatchFileSnapshot.read(location);
      },
      readAsync: (location) => {
        reads.push(location);
        return WatchFileSnapshot.readAsync(location);
      },
      statAsync: async (location) => {
        stats++;
        await hold;
        return WatchFileSnapshot.statAsync(location);
      },
    },
    async () => {
      listings++;
      return files;
    },
  );
  // Every directory watch that covers the sources loses its names.
  const gap = (): void => {
    const observing = recorder.watchers.filter(
      (watcher) =>
        watcher.active &&
        !files.includes(watcher.location) &&
        !path.relative(watcher.location, source).startsWith(".."),
    );
    assert.ok(observing.length !== 0, "a directory watch covers the sources");
    for (const watcher of observing) watcher.listener("rename", null);
  };
  const reset = (): void => {
    listings = stats = 0;
    reads.length = changes.length = 0;
  };
  const recovered = async (edited: string[], message: string) => {
    await topology.whenIdle();
    assert.deepEqual(reads, edited, `${size} members, ${message}: reads`);
    assert.deepEqual(
      changes,
      edited.map((file) => ({ kind: "compiler", path: file })),
      `${size} members, ${message}: reports`,
    );
    assert.equal(listings, 0, `${size} members, ${message}: listings`);
    assert.ok(stats !== 0, "the gap was examined");
    reset();
  };
  try {
    topology.refresh(false, files, undefined, Date.now());
    await topology.whenIdle();
    reset();

    // 1. Content.
    gap();
    await topology.whenIdle();
    const scan = stats;
    gap();
    await recovered([], "no change");
    fs.writeFileSync(files[3]!, "export const value3 = 22;\n");
    gap();
    await recovered([files[3]!], "one edit");
    fs.writeFileSync(files[4]!, "export const value4 = 2;\n");
    fs.utimesSync(files[4]!, past, past);
    gap();
    await recovered([files[4]!], "an edit under its old time");

    // 2. Entries.
    const staged = path.join(root, "staged.ts");
    fs.writeFileSync(staged, "export const value5 = 5;\n");
    fs.renameSync(staged, files[5]!);
    gap();
    await recovered([files[5]!], "an atomic replacement");
    fs.rmSync(files[6]!);
    gap();
    await topology.whenIdle();
    assert.ok(
      changes.some((change) => change.path === files[6]),
      `the deleted member is reported: ${JSON.stringify(changes)}`,
    );
    assert.equal(listings, 0);
    fs.writeFileSync(files[6]!, "export const value6 = 1;\n");
    gap();
    await topology.whenIdle();
    reset();

    // 3. A scan in progress.
    let release: () => void = () => {};
    hold = new Promise((resolve) => (release = resolve));
    gap();
    await waitFor(() => stats !== 0, "the scan starts", bounded());
    gap();
    // The check phase decides what this turn delivered, apart from the next.
    await new Promise<void>((resolve) => setImmediate(resolve));
    gap();
    fs.writeFileSync(files[7]!, "export const value7 = 77;\n");
    deliverWatchEvent(recorder.watchers, files[7]!, "change");
    await waitFor(() => changes.length !== 0, "the named edit", bounded());
    assert.deepEqual(
      changes,
      [{ kind: "compiler", path: files[7] }],
      "the scan holds no named event back",
    );
    hold = undefined;
    release();
    await topology.whenIdle();
    assert.equal(stats, 2 * scan, "both later gaps share one scan");
    assert.equal(changes.length, 1, "no scan reports the edit again");
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}

/** Fail an observation the topology never answers instead of waiting forever. */
function bounded(): { check: () => void } {
  const limit = Date.now() + 30_000;
  return { check: () => assert.ok(Date.now() < limit, "never observed") };
}
