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
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a watch hears every edit of every Program member, reports no read,
 * and lists for no event that cannot move membership, across seeded random
 * sequences of filesystem operations and builds (samchon/ttsc#2015,
 * samchon/ttsc#2016, samchon/ttsc#2018).
 *
 * The watch skips listings for reads of untracked files, lets a build's report
 * stand for listings, and lists after a build throws. A wrong judgment strands
 * a file: the Program reads it but the watch never tracks it, so its edits
 * start no rebuild. Review found each such case through one sequence someone
 * thought of; this test draws the sequences.
 *
 * The Program is what `main.ts` reaches through imports, so untracked sources
 * lie beside it; an import added to a member is followed by a build that
 * reports or throws, as `runWatch` follows it. Events are those each backend
 * delivers: Windows watches recursively, Linux and macOS per directory. The
 * seeds take turns over the three, on every system.
 *
 * 1. Watch a project whose listing is the sources `main.ts` reaches, with
 *    untracked sources and a `package.json` written past the file-time slack.
 * 2. For each fixed seed, apply random operations: import or unimport a source and
 *    report or throw a build, create, delete, edit or read an untracked source,
 *    read a member or `package.json`, nest a new directory, or report a build.
 * 3. After every operation: an edit of a random member is reported, a read is not,
 *    an untracked write is not, and, on Windows and Linux, a read of an
 *    untracked source or `package.json` unchanged since the first listing lists
 *    nothing. Every few operations, an edit of every member is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over a real directory tree; reported input changes and counted listings are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The expected members are the sources `main.ts` reaches on disk, which the supplied listing also returns, so the oracle does not depend on the topology's decisions.
 * @evidence contracts/testing.md#distinguishing-cases Imports followed by a report or a thrown build, untracked edits and reads, deletions, nested directories and package.json reads interleave under fixed seeds; a stranded member fails the edit check, a reported read or untracked write fails the report check, and a listing for a read of an unchanged untracked source or package.json fails the listing check, each with the operation history.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_tracks_every_member_across_random_edits(): Promise<void> {
  const platforms = ["win32", "linux", "darwin"] as const;
  const roots = Array.from({ length: 12 }, (_, index) => prepare(index + 1));
  // Every package.json predates its first listing by more than the slack
  // (#2018). The trees age together, so this waits about once.
  for (const root of roots) await waitPastFileTimeSlack(root);
  for (const [index, root] of roots.entries()) {
    const seed = index + 1;
    await run(root, seed, platforms[seed % platforms.length]!);
  }
}

/** Write one seed's project and return its folder. */
function prepare(seed: number): string {
  const root = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-random-members-${seed}-`),
  );
  const source = path.join(root, "src");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "main.ts"), "export const main = 0;\n");
  for (let index = 0; index < 4; ++index)
    fs.writeFileSync(
      path.join(source, `spare${index}.ts`),
      `export const spare${index} = ${index};\n`,
    );
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "fixture" }),
  );
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ files: ["src/main.ts"] }),
  );
  return root;
}

async function run(
  root: string,
  seed: number,
  platform: "darwin" | "linux" | "win32",
): Promise<void> {
  const source = path.join(root, "src");
  const main = path.join(source, "main.ts");
  const manifest = path.join(root, "package.json");
  const sources = (): string[] => {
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
  const importPattern = /^import "(\.[^"]+)";$/gm;
  const members = (): string[] => {
    const reached = new Set<string>();
    const visit = (file: string): void => {
      if (reached.has(file) || !fs.existsSync(file)) return;
      reached.add(file);
      for (const match of fs.readFileSync(file, "utf8").matchAll(importPattern))
        visit(path.resolve(path.dirname(file), `${match[1]!}.ts`));
    };
    visit(main);
    return [...reached].sort();
  };

  let listings = 0;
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
    () => {
      ++listings;
      return members();
    },
    undefined,
    undefined,
    undefined,
    undefined,
    { platform, streams: () => true },
  );
  const settled = async () => {
    await topology.whenIdle();
  };
  const narrowed = platform !== "darwin";
  let state = seed * 2654435761;
  const next = (bound: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state % bound;
  };
  const history: string[] = [];
  const context = () => `${platform} seed ${seed} after ${history.join(" ")}`;
  // A change naming the file, or a compiler invalidation naming none, which
  // rebuilds everything, hears an edit.
  const reported = (file: string): boolean =>
    changes.some((change) =>
      "path" in change && change.path !== undefined
        ? path.resolve(String(change.path)) === file
        : change.kind === "compiler" && change.invalidate === true,
    );
  // Untracked sources never written since the first listing: a read of one
  // is a last-access event the listing already saw.
  const pristine = new Set(sources().filter((file) => file !== main));
  const counted = async (action: () => void): Promise<number> => {
    const before = listings;
    action();
    await settled();
    return listings - before;
  };
  const heard = async (file: string): Promise<void> => {
    changes.length = 0;
    pristine.delete(file);
    await counted(() => {
      fs.appendFileSync(file, `// ${history.length}\n`);
      deliverWatchEvent(recorder.watchers, file, "change");
    });
    assert.ok(
      reported(file),
      `${context()}: the edit of ${path.basename(file)} is lost`,
    );
  };
  const build = async (): Promise<void> => {
    if (next(2) === 0) {
      await counted(() => topology.refresh(true, members()));
      history.push("report");
    } else {
      // A thrown build reports nothing, so the watch lists.
      await counted(() => topology.refresh(true));
      history.push("threw");
    }
  };
  let created = 0;
  try {
    topology.refresh(false, undefined, "reportFollows");
    await settled();
    topology.refresh(true, members());
    await settled();

    for (let step = 0; step < 40; ++step) {
      const reached = members();
      const untracked = sources().filter((file) => !reached.includes(file));
      changes.length = 0;
      const operation = next(10);
      if (operation <= 1 && untracked.length !== 0) {
        // Import an untracked source into a member, then build.
        const member = reached[next(reached.length)]!;
        const target = untracked[next(untracked.length)]!;
        const specifier = path
          .relative(path.dirname(member), target)
          .replace(/\\/g, "/")
          .replace(/\.ts$/, "");
        fs.appendFileSync(
          member,
          `import "${specifier.startsWith(".") ? specifier : `./${specifier}`}";\n`,
        );
        deliverWatchEvent(recorder.watchers, member, "change");
        await settled();
        history.push(`import:${path.basename(target)}`);
        await build();
      } else if (operation === 2 && reached.length > 1) {
        // Drop every import from main, then build.
        const text = fs.readFileSync(main, "utf8").replace(importPattern, "");
        fs.writeFileSync(main, text);
        deliverWatchEvent(recorder.watchers, main, "change");
        await settled();
        history.push("unimport");
        await build();
      } else if (operation === 3 && untracked.length !== 0) {
        const file = untracked[next(untracked.length)]!;
        if (next(2) === 0) {
          // A write to an untracked source may list, but reports no change.
          pristine.delete(file);
          await counted(() => {
            fs.appendFileSync(file, "// edited\n");
            deliverWatchEvent(recorder.watchers, file, "change");
          });
          history.push(`edit-untracked:${path.basename(file)}`);
          assert.ok(
            !reported(file),
            `${context()}: an untracked edit reported`,
          );
        } else if (pristine.has(file)) {
          const listed = await counted(() => {
            fs.readFileSync(file);
            deliverWatchEvent(recorder.watchers, file, "change");
          });
          history.push(`read-untracked:${path.basename(file)}`);
          if (narrowed)
            assert.equal(listed, 0, `${context()}: an untracked read listed`);
        }
      } else if (operation === 4) {
        const file = reached[next(reached.length)]!;
        await counted(() => {
          fs.readFileSync(file);
          deliverWatchEvent(recorder.watchers, file, "change");
        });
        history.push(`read:${path.basename(file)}`);
        assert.ok(!reported(file), `${context()}: a read was reported`);
      } else if (operation === 5) {
        const listed = await counted(() => {
          fs.readFileSync(manifest);
          deliverWatchEvent(recorder.watchers, manifest, "change");
        });
        history.push("read:package.json");
        if (narrowed)
          assert.equal(listed, 0, `${context()}: a package.json read listed`);
      } else if (operation === 6) {
        const file = path.join(source, `created${++created}.ts`);
        await counted(() => {
          fs.writeFileSync(file, `export const c${created} = 1;\n`);
          deliverWatchEvent(recorder.watchers, file, "rename");
        });
        history.push(`create:${path.basename(file)}`);
      } else if (operation === 7 && untracked.length > 1) {
        const file = untracked[next(untracked.length)]!;
        await counted(() => {
          fs.rmSync(file);
          deliverWatchEvent(recorder.watchers, file, "rename");
        });
        history.push(`delete:${path.basename(file)}`);
      } else if (operation === 8) {
        const directory = path.join(source, `nested${++created}`);
        const file = path.join(directory, "index.ts");
        await counted(() => {
          fs.mkdirSync(directory);
          fs.writeFileSync(file, `export const n${created} = 1;\n`);
          // A per-directory backend hears only the new directory; the
          // recursive Windows backend hears its entry too.
          deliverWatchEvent(recorder.watchers, directory, "rename");
          if (platform === "win32")
            deliverWatchEvent(recorder.watchers, file, "rename");
        });
        history.push(`nest:${path.relative(source, file)}`);
      } else {
        await counted(() => topology.refresh(true, members()));
        history.push("report");
      }

      const now = members();
      await heard(now[next(now.length)]!);
      if (step % 8 === 7) for (const file of now) await heard(file);
    }
  } finally {
    topology.close();
  }
}
