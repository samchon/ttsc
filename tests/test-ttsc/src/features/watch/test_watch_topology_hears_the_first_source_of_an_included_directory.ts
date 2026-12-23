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
 * Verifies a built project hears the first source of every directory its
 * `include` reaches, whether or not a member was ever there.
 *
 * The watched directories came from the members alone, so a source created in
 * an empty directory, or in an included directory outside the project, started
 * nothing (samchon/ttsc#2615).
 *
 * 1. Report the members of a project whose config includes `src`, an empty
 *    directory outside, a missing one and a missing file. Nothing starts, and a
 *    hidden, a package, an excluded and an output directory get no watcher of
 *    their own.
 * 2. Create a source in an empty directory of `src`, in one behind a link there,
 *    and in the empty directory outside: each is asked about.
 * 3. Create the missing file and the missing directory with a source: each is
 *    asked about. A further source in that directory is, too.
 * 4. Remove the directory outside: its watcher closes, since a new directory can
 *    get the identity of the old one. Create it again: the source it returns
 *    with is asked about, and so is the next one.
 * 5. Report the same members again: no watcher opens or closes. Report one more
 *    under the same config: the patterns' directories are not walked again.
 * 6. Remove `src/empty` from the patterns: its watcher closes with the report that
 *    follows, although no member moved.
 * 7. Create a source in an empty directory while the build runs: its report asks
 *    about it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology walks real directories and hears authored events only through watchers it holds; its questions are observed.
 * @evidence contracts/testing.md#independent-expectations The authored config fixes which directories a new source can join from.
 * @evidence contracts/testing.md#distinguishing-cases Inside and outside, empty and missing, behind a link, removed and returned, and created before the watch opened, each on the recursive and the per-directory backends, beside directories no pattern enters.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned workspaces with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_hears_the_first_source_of_an_included_directory(): Promise<void> {
  await Promise.all((["linux", "darwin", "win32"] as const).map(hear));
}

async function hear(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-included-${platform}-`),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const write = (location: string, text = "export {};\n"): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text);
    return location;
  };
  const passed = [
    at("app", "src", ".hidden"),
    at("app", "src", "node_modules", "pkg"),
    at("app", "src", "excluded"),
    at("app", "src", "out"),
  ];
  for (const directory of [
    ...passed,
    at("app", "src", "empty"),
    at("app", "src", "late", "deep"),
    at("target"),
    at("shared", "src"),
    at("extra"),
  ])
    fs.mkdirSync(directory, { recursive: true });
  fs.symlinkSync(
    at("target"),
    at("app", "src", "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const members = [write(at("app", "src", "main.ts"))];
  const configure = (exclude: string[]): string =>
    write(
      at("app", "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { outDir: "src/out" },
        exclude,
        files: ["../extra/missing.ts"],
        include: ["src", "../shared/src", "../later/src/**/*"],
      }),
    );
  const tsconfig = configure(["src/excluded"]);
  await waitPastFileTimeSlack(base);

  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const asked: string[] = [];
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: at("app"), files: [], projectRoot: at("app"), tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async (paths) => {
        asked.push(...paths);
        return "same";
      },
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => assert.fail("the build's report names the members"),
    undefined,
    undefined,
    async () => assert.fail("the host answers"),
    undefined,
    { platform, streams: () => true },
  );
  const named = (message: string): string => `${platform}: ${message}`;
  const active = () => recorder.watchers.filter((watcher) => watcher.active);
  const watched = (location: string): boolean =>
    active().some((watcher) => watcher.location === location);
  const report = async (
    startedAt: number,
    files: readonly string[] = members,
  ): Promise<string[]> => {
    topology.refresh(true, files, undefined, startedAt, startedAt);
    await topology.whenIdle();
    return asked.splice(0);
  };
  /** Deliver an event and require the source it brought to be asked about. */
  const expect = async (
    source: string,
    message: string,
    event = source,
  ): Promise<void> => {
    deliverWatchEvent(recorder.watchers, event, "rename");
    await topology.whenIdle();
    assert.deepEqual(asked.splice(0), [source], named(message));
  };
  try {
    // 1.
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    assert.deepEqual(await report(Date.now()), [], named("nothing is new"));
    for (const directory of passed)
      assert.ok(!watched(directory), named(`${directory} is passed over`));

    // 2.
    await expect(write(at("app", "src", "empty", "a.ts")), "an empty one");
    write(at("target", "a.ts"));
    deliverWatchEvent(recorder.watchers, at("target", "a.ts"), "rename");
    await topology.whenIdle();
    assert.equal(asked.splice(0).length, 1, named("one behind a link"));
    await expect(write(at("shared", "src", "a.ts")), "one outside");

    // 3.
    await expect(write(at("extra", "missing.ts")), "a missing file");
    await expect(
      write(at("later", "src", "a.ts")),
      "a missing directory",
      at("later"),
    );
    await expect(write(at("later", "src", "b.ts")), "one more in it");

    // 4.
    fs.rmSync(at("shared", "src"), { recursive: true });
    deliverWatchEvent(recorder.watchers, at("shared", "src"), "rename");
    await topology.whenIdle();
    asked.length = 0;
    assert.ok(
      !watched(at("shared", "src")),
      named("a watch does not stay with a directory that is gone"),
    );
    await expect(
      write(at("shared", "src", "b.ts")),
      "a directory that returned",
      at("shared", "src"),
    );
    await expect(write(at("shared", "src", "c.ts")), "the next one in it");

    // 5.
    const before = active();
    assert.deepEqual(await report(Date.now() + 5_000), []);
    assert.deepEqual(active(), before, named("an equal config opens nothing"));
    assert.deepEqual(changes, [], named("no answer moved the membership"));
    // Only another walk could find a directory no event told of.
    const silent = at("app", "src", "silent");
    fs.mkdirSync(silent);
    const joined = [...members, at("app", "src", "empty", "a.ts")];
    assert.deepEqual(await report(Date.now() + 5_000, joined), []);
    assert.ok(!watched(silent), named("an equal config is not walked again"));

    // 6.
    assert.equal(watched(at("app", "src", "empty")), platform !== "win32");
    configure(["src/excluded", "src/empty"]);
    assert.deepEqual(await report(Date.now() + 5_000), []);
    assert.ok(!watched(at("app", "src", "empty")), named("it is excluded now"));
  } finally {
    topology.close();
  }
  assert.deepEqual(active(), []);

  // 7.
  await waitPastFileTimeSlack(base);
  await race(platform, tsconfig, members, () =>
    write(at("app", "src", "late", "deep", "a.ts")),
  );
}

/** Create a source while the first build runs, before its directory is heard. */
async function race(
  platform: "darwin" | "linux" | "win32",
  tsconfig: string,
  members: readonly string[],
  create: () => string,
): Promise<void> {
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  let listings = 0;
  const root = path.dirname(tsconfig);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: () => undefined,
      onMembershipCandidates: async () => "unknown",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => assert.fail("a listing holds no thread"),
    undefined,
    undefined,
    async () => {
      ++listings;
      return [...members];
    },
    undefined,
    { platform, streams: () => true },
  );
  try {
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    const startedAt = Date.now();
    create();
    topology.refresh(true, members, undefined, startedAt, startedAt);
    await topology.whenIdle();
    assert.equal(listings, 1, `${platform}: a source the build can miss`);
  } finally {
    topology.close();
  }
}
