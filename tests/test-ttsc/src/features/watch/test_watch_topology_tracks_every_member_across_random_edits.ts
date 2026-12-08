import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch hears every edit of every Program member, and reports none
 * for a read, across seeded random sequences of filesystem operations
 * (samchon/ttsc#2015, samchon/ttsc#2016, samchon/ttsc#2018).
 *
 * The watch now skips listings for events it judges unable to move membership,
 * and lets a build's report stand for the listing after registration. A wrong
 * judgment strands a file: the Program gains it but the watch never tracks it,
 * so its edits start no rebuild. Each such case found by review took one
 * sequence someone thought of; this test draws the sequences, with the
 * platform's own event semantics, and checks the invariant against the files on
 * disk.
 *
 * 1. Watch a project whose listing is every `.ts` file below `src`, refresh as a
 *    reporting build does, and apply its report.
 * 2. For each fixed seed, apply random operations: create, delete, edit or read a
 *    source; create a nested directory with a source; read or rewrite
 *    `package.json`; and report or throw a build. Deliver the events the
 *    platform's backend would.
 * 3. After every operation, a read reports nothing, and an edit of a random member
 *    is reported; every few operations, an edit of every member is.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over a real directory tree; reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The expected members are the `.ts` files on disk, which the supplied listing also returns, so the oracle does not depend on the topology's decisions.
 * @evidence contracts/testing.md#distinguishing-cases Created, deleted, nested and read sources, rewritten and read package.json files, applied reports and thrown builds interleave under fixed seeds; a stranded member fails the edit check and a read reported as a change fails the read check, each with the operation history.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_tracks_every_member_across_random_edits(): Promise<void> {
  for (const seed of [1, 2]) await run(seed);
}

async function run(seed: number): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-random-members-${seed}-`),
  );
  const source = path.join(root, "src");
  const manifest = path.join(root, "package.json");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "main.ts"), "export const main = 0;\n");
  fs.writeFileSync(manifest, JSON.stringify({ name: "fixture" }));
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
  );
  const members = (): string[] => {
    const found: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const location = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(location);
        else if (entry.name.endsWith(".ts")) found.push(location);
      }
    };
    walk(source);
    return found.sort();
  };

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
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members(),
  );
  const settled = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await settleWatchEvents();
  };
  // Every backend reports appearance and removal as rename; Windows and
  // macOS watch recursively, Linux per directory.
  const recursive =
    process.platform === "win32" || process.platform === "darwin";
  let state = seed * 2654435761;
  const next = (bound: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state % bound;
  };
  const history: string[] = [];
  const reported = (file: string): boolean =>
    changes.some(
      (change) =>
        "path" in change &&
        change.path !== undefined &&
        path.resolve(String(change.path)) === file,
    );
  const heard = async (file: string): Promise<void> => {
    changes.length = 0;
    fs.appendFileSync(file, `// ${history.length}\n`);
    deliverWatchEvent(recorder.watchers, file, "change");
    await settled();
    assert.ok(
      reported(file),
      `seed ${seed}: the edit of ${path.relative(root, file)} is lost after ${history.join(" ")}`,
    );
  };
  let created = 0;
  try {
    topology.refresh(false, undefined, "reportFollows");
    await settled();
    topology.refresh(true, members());
    await settled();

    for (let step = 0; step < 40; ++step) {
      const current = members();
      const operation = next(9);
      changes.length = 0;
      if (operation === 0 || current.length < 2) {
        const file = path.join(source, `created${++created}.ts`);
        fs.writeFileSync(file, `export const c${created} = 1;\n`);
        deliverWatchEvent(recorder.watchers, file, "rename");
        history.push(`create:${path.basename(file)}`);
      } else if (operation === 1) {
        const file = current[next(current.length)]!;
        fs.rmSync(file);
        deliverWatchEvent(recorder.watchers, file, "rename");
        history.push(`delete:${path.basename(file)}`);
      } else if (operation === 2) {
        const directory = path.join(source, `nested${++created}`);
        const file = path.join(directory, "index.ts");
        fs.mkdirSync(directory);
        fs.writeFileSync(file, `export const n${created} = 1;\n`);
        // A per-directory backend hears only the new directory; a recursive
        // one hears its entry too.
        deliverWatchEvent(recorder.watchers, directory, "rename");
        if (recursive) deliverWatchEvent(recorder.watchers, file, "rename");
        history.push(`nest:${path.relative(source, file)}`);
      } else if (operation === 3) {
        const file = current[next(current.length)]!;
        fs.readFileSync(file);
        deliverWatchEvent(recorder.watchers, file, "change");
        await settled();
        assert.ok(
          !reported(file),
          `seed ${seed}: a read of ${path.basename(file)} was reported after ${history.join(" ")}`,
        );
        history.push(`read:${path.basename(file)}`);
      } else if (operation === 4) {
        fs.readFileSync(manifest);
        deliverWatchEvent(recorder.watchers, manifest, "change");
        history.push("read:package.json");
      } else if (operation === 5) {
        fs.writeFileSync(
          manifest,
          JSON.stringify({ name: "fixture", version: `${step}.0.0` }),
        );
        deliverWatchEvent(recorder.watchers, manifest, "change");
        history.push("write:package.json");
      } else if (operation === 6) {
        topology.refresh(true, members());
        history.push("report");
      } else if (operation === 7) {
        topology.refresh(true, undefined, "awaitedOnly");
        history.push("threw");
      } else {
        const file = current[next(current.length)]!;
        history.push(`edit:${path.basename(file)}`);
      }
      await settled();

      const now = members();
      if (now.length !== 0) await heard(now[next(now.length)]!);
      if (step % 8 === 7) for (const file of now) await heard(file);
    }
  } finally {
    topology.close();
  }
}
