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
import { crowdDirectory } from "../../internal/crowdDirectory";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a directory watch that lost its names reads only the members whose
 * metadata moved, at any Program size (samchon/ttsc#2147).
 *
 * One overflowed watch buffer read every tracked file's bytes and listed the
 * Program, while the thread that empties the buffer waited.
 *
 * 1. With 10 and with 40 members, deliver an event without a name after no change,
 *    after one edit, and after a same-size edit that restored the modification
 *    time: only the edited file is read, and nothing is listed.
 * 2. Replace a member by a rename and delete another one: both are reported.
 * 3. Hold the scan, lose names twice more and edit a member with a named event:
 *    the named edit is reported meanwhile, and one more scan follows.
 * 4. On a recursive and a per-directory backend, create a source, a directory with
 *    a source and a source in a deeper directory: one question names the three
 *    and the manifest the deeper directory may have lost.
 * 5. Edit a manifest above a member in place, then delete it: each rebuilds.
 * 6. Lose names while nothing tells when membership was read, and lose more names
 *    than a question should hold: each lists the Program once instead.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology recovers authored gaps over real files; its metadata reads, content reads, questions, listings and reports are observed.
 * @evidence contracts/testing.md#independent-expectations The test makes each change, so what to read, to ask about and to report is known before the gap.
 * @evidence contracts/testing.md#distinguishing-cases Two Program sizes separate per-change from per-member reads; no change, an edit, a restored time, a replacement, a deletion and gaps during a scan are separate steps. An entry whose directory moved stands beside a manifest whose directory did not, and a nameable gap beside two that are not.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects, recorded watchers and counted reads, which forward to the native ones; no compiler or OS subscription starts.
 */
export async function test_watch_topology_reads_only_what_moved_after_a_directory_gap(): Promise<void> {
  for (const size of [10, 40]) await recover(size);
  for (const platform of ["linux", "win32"] as const) await appear(platform);
}

/** Lose the names of entries that are no members. */
async function appear(platform: "linux" | "win32"): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-gap-names-${platform}-`),
  );
  const write = (name: string, text = "export {};\n"): string => {
    const file = path.join(root, "src", ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  let members = [write("main.ts"), write("a/b/member.ts")];
  const manifest = write("package.json", "{}\n");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  const open = (listed?: Promise<void>) => {
    let listings = 0;
    const changes: WatchInputChange[] = [];
    const questions: string[][] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async (paths) => {
          questions.push(paths.map((file) => path.basename(file)).sort());
          return "moved";
        },
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members,
      undefined,
      undefined,
      async () => {
        ++listings;
        await listed;
        return members;
      },
      undefined,
      { platform, streams: () => true },
    );
    /** What followed since the last call, once the topology is idle. */
    const settled = async () => {
      await topology.whenIdle();
      const seen = {
        changes: changes.splice(0),
        listings,
        questions: questions.splice(0),
      };
      listings = 0;
      return seen;
    };
    return {
      /** Every directory watch in the project loses its names. */
      lose: async (
        expected: Partial<Awaited<ReturnType<typeof settled>>>,
        message: string,
      ): Promise<void> => {
        for (const watcher of [...recorder.watchers])
          if (
            watcher.active &&
            !path.relative(root, watcher.location).startsWith("..") &&
            fs.statSync(watcher.location).isDirectory()
          )
            watcher.listener("rename", null);
        assert.deepEqual(
          await settled(),
          { changes: [], listings: 0, questions: [], ...expected },
          `${platform}: ${message}`,
        );
      },
      settled,
      topology,
    };
  };

  await waitPastFileTimeSlack(root);
  const watch = open();
  try {
    // 4.
    watch.topology.refresh(false, members, undefined, Date.now());
    await watch.settled();
    const created = ["added.ts", "fresh/new.ts", "a/b/deep.ts"].map((name) =>
      write(name),
    );
    await watch.lose(
      {
        changes: [{ invalidate: true, kind: "compiler" }],
        // Nothing tells whether the moved `a/b` had a manifest before.
        questions: [["added.ts", "deep.ts", "new.ts", "package.json"]],
      },
      "sources that appeared at three places",
    );
    members = [...members, ...created];
    await waitPastFileTimeSlack(root);
    watch.topology.refresh(true, members, undefined, Date.now());
    assert.deepEqual((await watch.settled()).changes, []);

    // 5.
    const rebuilt: WatchInputChange[] = [
      { invalidate: true, kind: "compiler", path: manifest },
    ];
    write("package.json", '{ "type": "module" }\n');
    await watch.lose({ changes: rebuilt }, "an edited manifest");
    fs.rmSync(manifest);
    await watch.lose(
      { changes: rebuilt, questions: [["package.json"]] },
      "a deleted manifest",
    );
  } finally {
    watch.topology.close();
  }

  // 6. A report that does not say when its build began dates no entry until the
  // listing its registration starts has ended.
  let end: () => void = () => {};
  const undated = open(new Promise<void>((resolve) => (end = resolve)));
  let release: () => void = () => {};
  try {
    undated.topology.refresh(false, members);
    const lost = undated.lose(
      { listings: 2 },
      "a membership of an unknown time",
    );
    // The check phase decides the lost names, which starts their scan.
    for (const _ of [1, 2])
      await new Promise<void>((resolve) => setImmediate(resolve));
    end();
    await lost;
    release = crowdDirectory(write("a/b/new.ts", ""), 1_024);
    await undated.lose({ listings: 1 }, "more names than one question holds");
  } finally {
    undated.topology.close();
    release();
  }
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
    await waitFor(() => stats !== 0, "the scan starts", { turns: 300 });
    gap();
    // The check phase decides what this turn delivered, apart from the next.
    await new Promise<void>((resolve) => setImmediate(resolve));
    gap();
    fs.writeFileSync(files[7]!, "export const value7 = 77;\n");
    deliverWatchEvent(recorder.watchers, files[7]!, "change");
    await waitFor(() => changes.length !== 0, "the named edit", {
      turns: 300,
    });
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
