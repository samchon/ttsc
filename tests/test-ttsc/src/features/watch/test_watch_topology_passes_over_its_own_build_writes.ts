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

/**
 * Verifies a watch passes over the writes ttsc makes in its own build cache and
 * the outputs the compiler emits, and still hears every input
 * (samchon/ttsc#1954).
 *
 * Ttsc writes identity listings, use markers and answers into the cache while
 * it proves plugin sources, and the build rewrites its outputs. Each write
 * listed the whole program again or rescanned the project inputs, so a rebuild
 * ended with several listings. tsc's watch passes over the files its program
 * emitted.
 *
 * 1. Watch a project whose configured cache directory lies inside it, does not
 *    exist yet and is spelled through a link, with the project root as a
 *    project-input reload directory. Write an identity listing and a plugin use
 *    marker in the cache, create the cache directory entry, and rewrite the
 *    emitted output: assert no listing and no rescan.
 * 2. Write a JSON file outside the cache and a new source file: assert each lists
 *    the program again, and the JSON file rescans the project.
 * 3. Make a compiler member of a file inside the cache through the listing a
 *    source change starts, edit it, and assert the edit is reported. Declare a
 *    plugin source, a project input and a reload file inside the cache, edit
 *    each, and assert it is reported.
 * 4. Write below a Go build cache inside the project: assert no listing where
 *    ttsc's own variable names it, and one where `GOCACHE` does. Retarget a
 *    dedicated cache link outside the project and check both physical paths
 *    before and after removing the link (#3110).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications; compiler listings and project-root rescans counted through its supplied operations, and reported input changes, are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The configured cacheDir names ttsc's cache independently of the default location, and tsconfig's outDir and rootDir fix the emitted output path; a JSON name and a new source are compiler-readable names that must list.
 * @evidence contracts/testing.md#distinguishing-cases The same JSON kind of write is passed over inside the configured cache and lists and rescans outside it; the cache's own directory entry reaches the per-directory backend, so both backends decide a passed-over write; a member, a plugin source, a project input and a reload file inside the cache are still heard; the same Go object is ttsc's own write or the user's by the variable that names its cache.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_passes_over_its_own_build_writes(): Promise<void> {
  // 4. Only a Go build cache that is ttsc's own is passed over.
  assert.deepEqual(
    await writeGoCache((cache) => ({ TTSC_GO_CACHE_DIR: cache })),
    [0],
    "a write in ttsc's Go build cache lists nothing",
  );
  assert.deepEqual(
    await writeGoCache((cache) => ({ GOCACHE: cache, TTSC_GO_CACHE_DIR: "" })),
    [1],
    "a write in the user's Go build cache is decided",
  );
  assert.deepEqual(
    await writeGoCache((cache) => ({ TTSC_GO_CACHE_DIR: cache }), true),
    [0, 0, 1, 1],
    "stale physical cache roots after link replacement or removal",
  );

  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-own-writes-"),
  );
  const source = path.join(root, "src");
  const cache = path.join(root, "build-cache");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "main.ts"), "export const a = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { outDir: "lib", rootDir: "src" },
      include: ["src"],
    }),
  );

  let members: string[] = [];
  const listings: string[][] = [];
  let rootReads = 0;
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  // The configured spelling leads through a link, and events name the place it
  // leads to once the cache exists.
  const alias = path.join(TestProject.tmpdir("ttsc-watch-own-alias-"), "app");
  fs.symlinkSync(root, alias, "junction");
  const topology = new WatchTopology(
    {
      cacheDir: path.join(alias, path.basename(cache)),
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
    ((location: fs.PathLike, options?: unknown) => {
      if (path.resolve(String(location)) === root) rootReads++;
      return fs.readdirSync(location, options as never);
    }) as typeof fs.readdirSync,
    () => {
      const listed = [
        ...fs.readdirSync(source).map((name) => path.join(source, name)),
        ...members,
      ].sort();
      listings.push(listed);
      return listed;
    },
  );
  const decided = async () => {
    await topology.whenIdle();
  };
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    topology.setProjectInputs({
      files: [],
      globs: [],
      reloadDirectories: [root],
      reloadFiles: [],
      root,
    });
    await topology.whenIdle();

    // 1. ttsc's own writes and the compiler's output.
    fs.mkdirSync(cache, { recursive: true });
    const listed = listings.length;
    const reads = rootReads;
    deliverWatchEvent(recorder.watchers, cache, "rename");
    const identity = path.join(cache, "identities", "a.json");
    write(identity, "{}\n");
    deliverWatchEvent(recorder.watchers, identity, "rename");
    deliverWatchEvent(recorder.watchers, identity, "change");
    const marker = path.join(cache, "plugins", "b", ".last-used");
    write(marker, "1\n");
    deliverWatchEvent(recorder.watchers, marker, "change");
    const output = path.join(root, "lib", "main.js");
    write(output, "export const a = 1;\n");
    deliverWatchEvent(recorder.watchers, output, "change");
    await decided();
    assert.equal(listings.length, listed, "no write of ttsc's lists again");
    assert.equal(rootReads, reads, "no write of ttsc's rescans the project");

    // 2. The same kind of write outside the cache is still decided.
    const data = path.join(root, "c.json");
    write(data, "{}\n");
    deliverWatchEvent(recorder.watchers, data, "rename");
    await decided();
    assert.equal(
      listings.length,
      listed + 1,
      "a JSON write outside the cache lists again",
    );
    assert.ok(rootReads > reads, "and rescans the project");
    const added = path.join(source, "added.ts");
    write(added, "export const b = 1;\n");
    deliverWatchEvent(recorder.watchers, added, "rename");
    await decided();
    assert.ok(listings.at(-1)!.includes(added), "a new source is listed");

    // 3. A compiler member inside the cache is still heard. Its creation is a
    // write there, so a source change brings it into the next listing.
    const held = path.join(cache, "held.ts");
    write(held, "export const c = 1;\n");
    members = [held];
    const another = path.join(source, "another.ts");
    write(another, "export const d = 1;\n");
    deliverWatchEvent(recorder.watchers, another, "rename");
    await decided();
    assert.ok(listings.at(-1)!.includes(held), "the member is listed");
    changes.length = 0;
    write(held, "export const c = 2;\n");
    deliverWatchEvent(recorder.watchers, held, "change");
    await decided();
    assert.ok(
      changes.some(
        (change) =>
          "path" in change && path.resolve(String(change.path)) === held,
      ),
      `the member's edit is reported: ${JSON.stringify(changes)}`,
    );

    // So is every other input declared there.
    const inputs = [
      [path.join(cache, "rules", "rule.go"), "plugin"],
      [path.join(cache, "declared.json"), "project"],
      [path.join(cache, "reload.json"), "config"],
    ] as const;
    for (const [location] of inputs) write(location, "1\n");
    topology.setExtraInputs([path.dirname(inputs[0][0])]);
    topology.setProjectInputs({
      files: [inputs[1][0]],
      globs: [],
      reloadDirectories: [root],
      reloadFiles: [inputs[2][0]],
      root,
    });
    await decided();
    for (const [location, kind] of inputs) {
      changes.length = 0;
      write(location, "22\n");
      deliverWatchEvent(recorder.watchers, location, "change");
      await decided();
      assert.ok(
        changes.some(
          (change) => change.kind === kind && change.path === location,
        ),
        `the ${kind} input's edit is reported: ${JSON.stringify(changes)}`,
      );
    }
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}

/**
 * Write below a Go build cache inside the project.
 *
 * @param env Which variable names the cache.
 * @param relink Whether to move the cache through an unwatched junction.
 * @returns How many listings each write started.
 */
async function writeGoCache(
  env: (cache: string) => NodeJS.ProcessEnv,
  relink: boolean = false,
): Promise<number[]> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-go-cache-"),
  );
  const main = path.join(root, "src", "main.ts");
  const cache = path.join(root, "go-build");
  const object = path.join(cache, "ab", "object.json");
  for (const file of [main, object]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
  );
  const selected = relink
    ? path.join(TestProject.tmpdir("ttsc-watch-cache-link-"), "selected")
    : cache;
  if (relink) fs.symlinkSync(cache, selected, "junction");
  let listings = 0;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      env: env(selected),
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      ++listings;
      return [main];
    },
    undefined,
    undefined,
    undefined,
    undefined,
    // The recursive backend hears below a directory that holds no member.
    { platform: "win32", streams: () => true },
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    const counts: number[] = [];
    const write = async (file: string): Promise<void> => {
      listings = 0;
      fs.writeFileSync(file, "{}\n");
      deliverWatchEvent(recorder.watchers, file, "rename");
      await topology.whenIdle();
      counts.push(listings);
    };
    await write(object);
    if (relink) {
      const replacement = path.join(root, "other-cache");
      const next = path.join(replacement, "ab", "object.json");
      fs.mkdirSync(path.dirname(next), { recursive: true });
      fs.unlinkSync(selected);
      fs.symlinkSync(replacement, selected, "junction");
      await write(next);
      await write(object);
      fs.unlinkSync(selected);
      await write(next);
    }
    return counts;
  } finally {
    topology.close();
  }
}
