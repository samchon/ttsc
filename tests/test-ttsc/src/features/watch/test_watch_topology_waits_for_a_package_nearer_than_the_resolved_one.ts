import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch hears a package appear nearer to a source than the copy
 * the Program resolved, however its files arrive.
 *
 * Resolution prefers the nearest `node_modules`. The Program had no member in a
 * nearer one, so nothing heard it and the watch went on with the farther copy
 * (samchon/ttsc#2418). An install can create the directory first and write into
 * it afterwards, which the watch then missed (samchon/ttsc#2515).
 *
 * 1. Watch a project whose two packages, one of them scoped, lie in the
 *    `node_modules` of the workspace. A package that appears beside them is asked
 *    about, since an installed declaration may have looked for it. A build that
 *    began after it stood ends the watch inside it, one that began before does
 *    not, and its removal and return are asked about again. One that an installed
 *    declaration names stays watched (samchon/ttsc#2595), and a further build
 *    over the same members asks the disk nothing about it (samchon/ttsc#2702).
 * 2. Create a nearer `node_modules` with a cache and an unrelated package: nothing
 *    starts.
 * 3. Create the first package empty, put another empty directory in its place,
 *    then write its manifest, a directory and its declarations: only the last
 *    starts a build. Create the scoped one with its manifest and an empty
 *    directory, then its declarations: the same holds.
 * 4. Nest an unrelated package in the first package's own folder, then the other
 *    member package: only that one starts a build (samchon/ttsc#2447).
 * 5. While a build runs, create one package whole and the other empty in a nearer
 *    `node_modules` that exists already: the build's report starts one more.
 * 6. Write the declarations of the empty one: one build starts.
 * 7. Start again over both packages standing without declarations. One gets them in
 *    a folder deep inside while the first build runs, the other afterwards: each
 *    starts a build (samchon/ttsc#2578).
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology looks at real directories and hears authored events only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations Node's resolution order, written out over the same tree, fixes which copy each source receives.
 * @evidence contracts/testing.md#distinguishing-cases A cache and an unrelated package beside both packages; an empty, a partial and a whole one; an event and a build that raced it; recursive and per-directory watches; a source of the project and of a sibling; a host that answers, one that cannot, and none.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned workspaces with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_waits_for_a_package_nearer_than_the_resolved_one(): Promise<void> {
  // Every platform meets every host, and each owner meets both of them all.
  const owners = ["app", "sibling"] as const;
  await Promise.all(
    (["linux", "darwin", "win32"] as const).flatMap((platform, row) =>
      (["answers", "unknown", "none"] as const).map((host, column) =>
        wait(platform, owners[(row + column) % 2]!, host),
      ),
    ),
  );
}

async function wait(
  platform: "darwin" | "linux" | "win32",
  owner: "app" | "sibling",
  host: "answers" | "none" | "unknown",
): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-nearer-${platform}-${owner}-${host}-`),
  );
  const root = path.join(base, "packages", "app");
  // The recursive backend watches the project, and a sibling only by its sources.
  const importer = path.join(base, "packages", owner);
  const nearer = path.join(importer, "node_modules");
  const create = (...parts: string[]): string => {
    const location = path.join(...parts);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(
      location,
      location.endsWith(".json") ? "{}\n" : "export {};\n",
      "utf8",
    );
    return location;
  };
  const tsconfig = path.join(root, "tsconfig.json");
  const main = create(root, "src", "main.ts");
  const source = create(importer, "src", "source.ts");
  fs.writeFileSync(
    create(base, "node_modules", "dep", "index.d.ts"),
    'export * from "wanted/sub";\n',
    "utf8",
  );
  create(base, "node_modules", "@scope", "scoped", "index.d.ts");
  fs.writeFileSync(tsconfig, JSON.stringify({ include: ["src"] }), "utf8");
  await waitPastFileTimeSlack(base);

  /** The declarations a file's import of a package receives. */
  const resolve = (from: string, ...name: string[]): string => {
    for (let directory = path.dirname(from); ; ) {
      for (const entry of ["index.d.ts", path.join("dist", "index.d.ts")]) {
        const file = path.join(directory, "node_modules", ...name, entry);
        if (fs.existsSync(file)) return file;
      }
      assert.notEqual(directory, base, `${name.join("/")} is installed`);
      directory = path.dirname(directory);
    }
  };
  // The source imports both packages, and the first imports the second.
  const list = (): string[] => {
    const dep = resolve(source, "dep");
    return [
      ...new Set([
        main,
        source,
        dep,
        resolve(source, "@scope", "scoped"),
        resolve(dep, "@scope", "scoped"),
      ]),
    ];
  };

  const open = () => {
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const asked: string[] = [];
    const changes: WatchInputChange[] = [];
    const looked: string[] = [];
    let program = list();
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        ...(host === "none"
          ? {}
          : {
              onMembershipCandidates: async (paths: readonly string[]) => {
                asked.push(...paths);
                return host === "unknown"
                  ? ("unknown" as const)
                  : list().join() === program.join()
                    ? ("same" as const)
                    : ("moved" as const);
              },
            }),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      {
        ...WatchFileSnapshot,
        stat: (location) => {
          looked.push(location);
          return WatchFileSnapshot.stat(location);
        },
      },
      async () => list(),
      undefined,
      { platform, streams: () => true },
    );
    /** Whether a build was asked for; its report follows. */
    const builds = async (): Promise<boolean> => {
      await topology.whenIdle();
      const told = changes.splice(0);
      for (const { invalidate, kind } of told)
        assert.deepEqual({ invalidate, kind }, build);
      if (told.length === 0) return false;
      program = list();
      topology.refresh(true, program, undefined, Date.now() + 5_000);
      await topology.whenIdle();
      assert.deepEqual(changes, [], named("a report asks for no other build"));
      return true;
    };
    return {
      asked,
      builds,
      /** The paths whose metadata the topology asked for. */
      looked,
      /** Report the same members from a build that began then. */
      report: async (startedAt: number): Promise<void> => {
        const readSince = Date.now() + 5_000;
        topology.refresh(true, program, undefined, readSince, startedAt);
        await topology.whenIdle();
        assert.deepEqual(changes, [], named("the same members are reported"));
      },
      /** Whether a watcher is open at or below a directory. */
      watches: (directory: string): boolean =>
        recorder.watchers.some(
          ({ active, location }) =>
            active && `${location}${path.sep}`.startsWith(directory + path.sep),
        ),
      event: (location: string): Promise<boolean> => {
        deliverWatchEvent(recorder.watchers, location, "rename");
        return builds();
      },
      topology,
    };
  };
  const build = { invalidate: true, kind: "compiler" };
  const named = (message: string): string =>
    `${platform}, ${owner}, ${host}: ${message}`;

  const watch = open();
  const expect = async (
    asks: boolean,
    location: string,
    message: string,
  ): Promise<void> =>
    assert.equal(await watch.event(location), asks, named(message));
  try {
    // 1.
    watch.topology.refresh(false);
    assert.equal(await watch.builds(), false);

    // An installed declaration may have looked for it (samchon/ttsc#2542).
    const peer = create(base, "node_modules", "peer", "index.d.ts");
    await expect(false, path.dirname(peer), "a package beside the resolved");
    assert.equal(
      watch.asked.includes(peer),
      host !== "none",
      named("the host is asked about it"),
    );
    const installed = path.dirname(peer);
    const wanted = path.dirname(
      create(base, "node_modules", "wanted", "package.json"),
    );
    await expect(false, wanted, "a part of a package a declaration names");
    await watch.report(1);
    if (host !== "none")
      assert.ok(watch.watches(installed), named("it may still be written"));
    await watch.report(Date.now() + 5_000);
    assert.ok(!watch.watches(installed), named("nothing names it"));
    if (host !== "none")
      assert.ok(watch.watches(wanted), named("a declaration names it"));
    watch.looked.length = 0;
    await watch.report(Date.now() + 5_000);
    assert.deepEqual(
      watch.looked.filter((location) => location.startsWith(wanted)),
      [],
      named("the same members ask it for nothing (samchon/ttsc#2702)"),
    );
    fs.rmSync(installed, { recursive: true });
    await expect(false, installed, "its removal");
    watch.asked.length = 0;
    create(peer);
    await expect(false, installed, "its return");
    assert.equal(
      watch.asked.includes(peer),
      host !== "none",
      named("the host is asked about it again"),
    );

    // 2.
    create(nearer, ".cache", "ttsc", "entry");
    await expect(false, nearer, "only a cache");
    create(nearer, "other", "index.d.ts");
    await expect(
      false,
      path.join(nearer, "other"),
      "a package no member belongs to",
    );

    // 3.
    const dep = path.join(nearer, "dep");
    fs.mkdirSync(dep);
    await expect(false, dep, "an empty nearer package");
    fs.renameSync(dep, path.join(base, "former"));
    fs.mkdirSync(dep);
    await expect(false, dep, "another empty one in its place");
    await expect(false, create(dep, "package.json"), "only its manifest");
    fs.mkdirSync(path.join(dep, "dist"));
    await expect(false, path.join(dep, "dist"), "an empty directory in it");
    await expect(true, create(dep, "dist", "index.d.ts"), "its declarations");

    const scoped = path.join(nearer, "@scope", "scoped");
    create(scoped, "package.json");
    fs.mkdirSync(path.join(scoped, "dist"));
    await expect(false, path.dirname(scoped), "a part of a scoped package");
    await expect(true, create(scoped, "dist", "index.d.ts"), "the rest of it");

    // 4.
    const nested = path.join(dep, "node_modules");
    create(nested, "other", "index.d.ts");
    await expect(
      false,
      nested,
      "a package no member belongs to, inside a package",
    );
    assert.equal(
      watch.asked.includes(path.join(nested, "other", "index.d.ts")),
      host !== "none",
      named("the host is asked about a package of a new node_modules"),
    );
    create(nested, "@scope", "scoped", "index.d.ts");
    await expect(
      true,
      path.join(nested, "@scope"),
      "a package nested inside another one",
    );
    // The copy that named the wanted one is no member any longer.
    for (const unnamed of [
      installed,
      wanted,
      path.join(nearer, "other"),
      path.join(nested, "other"),
    ])
      assert.ok(!watch.watches(unnamed), named(`${unnamed} is left`));
  } finally {
    watch.topology.close();
  }

  // 5.
  for (const name of ["dep", "@scope"])
    fs.rmSync(path.join(nearer, name), { recursive: true });
  await waitPastFileTimeSlack(base);
  const building = open();
  try {
    building.topology.refresh(false, undefined, "reportFollows");
    assert.equal(await building.builds(), false);
    const read = list();
    const startedAt = Date.now();
    create(nearer, "dep", "index.d.ts");
    const scoped = path.join(nearer, "@scope", "scoped");
    fs.mkdirSync(scoped, { recursive: true });
    building.topology.refresh(true, read, undefined, startedAt, startedAt);
    assert.equal(
      await building.builds(),
      true,
      named("a nearer package created during the first build"),
    );

    // 6.
    assert.equal(
      await building.event(create(scoped, "index.d.ts")),
      true,
      named("the declarations of a package that was empty then"),
    );
  } finally {
    building.topology.close();
  }

  // 7.
  const unbuilt = ["dep", path.join("@scope", "scoped")].map((name) =>
    path.join(nearer, name),
  );
  for (const directory of unbuilt) {
    fs.rmSync(directory, { recursive: true });
    create(directory, "package.json");
    fs.mkdirSync(path.join(directory, "dist"));
  }
  await waitPastFileTimeSlack(base);
  const standing = open();
  try {
    standing.topology.refresh(false, undefined, "reportFollows");
    assert.equal(await standing.builds(), false);
    const read = list();
    const startedAt = Date.now();
    create(unbuilt[1]!, "dist", "index.d.ts");
    standing.topology.refresh(true, read, undefined, startedAt, startedAt);
    assert.equal(
      await standing.builds(),
      true,
      named("declarations deep in a standing package during the build"),
    );
    assert.equal(
      await standing.event(create(unbuilt[0]!, "dist", "index.d.ts")),
      true,
      named("declarations of a package that stood before the watch"),
    );
  } finally {
    standing.topology.close();
  }
}
