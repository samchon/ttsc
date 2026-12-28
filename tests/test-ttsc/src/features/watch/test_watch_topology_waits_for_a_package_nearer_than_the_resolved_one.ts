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
 *    `node_modules` of the workspace. A package that appears beside them is
 *    asked about, since an installed declaration may have looked for it. A
 *    build that began after it stood ends the watch inside it, one that began
 *    before does not, and its removal and return are asked about again. One
 *    that an installed declaration names stays watched (samchon/ttsc#2595),
 *    even when the name is escaped (#3479). A further build over the same
 *    members asks the disk nothing about it (samchon/ttsc#2702).
 * 2. Create a nearer `node_modules` with a cache and an unrelated package: nothing
 *    starts. Create the first package empty, put another empty directory in its
 *    place, then write its manifest, a directory and its declarations: only the
 *    last starts a build. Create the scoped one with its manifest and an empty
 *    directory, then its declarations: the same holds.
 * 3. Nest an unrelated package in the first package's own folder, then the other
 *    member package: only that one starts a build (samchon/ttsc#2447). While a
 *    build runs, create one package whole and the other empty in a nearer
 *    `node_modules` that exists already: the build's report starts one more.
 *    Write the declarations of the empty one: one build starts.
 * 4. Start again over both packages standing without declarations. One gets them
 *    in a folder deep inside while the first build runs, the other afterwards:
 *    each starts a build (samchon/ttsc#2578). Start again and create the first
 *    `node_modules` in the own folder of a package whose members all lie
 *    deeper: an unrelated package in it is asked about, and a member's package
 *    starts a build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology looks at real directories and hears authored events only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations Node's resolution order, written out over the same tree, fixes which copy each source receives.
 * @evidence contracts/testing.md#distinguishing-cases A cache and an unrelated package beside both packages; an empty, a partial and a whole one; an event and a build that raced it; recursive and per-directory watches; a source of the project and of a sibling; a host that answers, one that cannot, and none.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned workspaces with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_waits_for_a_package_nearer_than_the_resolved_one(): Promise<void> {
  await Promise.all([wait("app"), wait("sibling")]);
}

/**
 * Play the case with one importing package, before a watch of every platform
 * and host.
 *
 * Each host takes another path to the directories that arrived, and which of
 * them that path watches depends on the platform and on whether they lie in the
 * project. So a fault can need all three, and every combination is played. The
 * watches only read the disk, so all of them hear the same writes to one tree.
 */
async function wait(owner: "app" | "sibling"): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-nearer-${owner}-`),
  );
  const root = path.join(base, "packages", "app");
  // The recursive backend watches the project, and a sibling only by its sources.
  const importer = path.join(base, "packages", owner);
  const nearer = path.join(importer, "node_modules");
  /** What the Program lists, until a file comes or goes. */
  let listed: string[] | undefined;
  const create = (...parts: string[]): string => {
    const location = path.join(...parts);
    listed = undefined;
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(
      location,
      location.endsWith(".json") ? "{}\n" : "export {};\n",
      "utf8",
    );
    return location;
  };
  const remove = (location: string): void => {
    listed = undefined;
    fs.rmSync(location, { recursive: true });
  };
  const tsconfig = path.join(root, "tsconfig.json");
  const main = create(root, "src", "main.ts");
  const source = create(importer, "src", "source.ts");
  fs.writeFileSync(
    create(base, "node_modules", "dep", "index.d.ts"),
    owner === "app"
      ? 'export * from "wanted/sub";\n'
      : 'export * from "wa\\u006eted/sub";\n',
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
    if (listed === undefined) {
      const dep = resolve(source, "dep");
      listed = [
        ...new Set([
          main,
          source,
          dep,
          resolve(source, "@scope", "scoped"),
          resolve(dep, "@scope", "scoped"),
        ]),
      ];
    }
    return [...listed];
  };

  const open = (
    platform: "darwin" | "linux" | "win32",
    host: "answers" | "none" | "unknown",
  ) => {
    const named = (message: string): string =>
      `${platform}, ${owner}, ${host}: ${message}`;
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
      /** Whether there is a host to ask. */
      hosted: host !== "none",
      /** The paths whose metadata the topology asked for. */
      looked,
      named,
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
  const openAll = () =>
    (["linux", "darwin", "win32"] as const).flatMap((platform) =>
      (["answers", "unknown", "none"] as const).map((host) =>
        open(platform, host),
      ),
    );

  const watches = openAll();
  /** Tell every watch of an event, and compare whether it starts a build. */
  const expect = async (
    starts: boolean,
    location: string,
    message: string,
  ): Promise<void> => {
    for (const { event, named } of watches)
      assert.equal(await event(location), starts, named(message));
  };
  /** Every host there is was asked about a path. */
  const asks = (location: string, message: string): void => {
    for (const { asked, hosted, named } of watches)
      assert.equal(asked.includes(location), hosted, named(message));
  };
  try {
    // 1.
    for (const { builds, named, topology } of watches) {
      topology.refresh(false);
      assert.equal(await builds(), false, named("the first listing"));
    }

    // An installed declaration may have looked for it (samchon/ttsc#2542).
    const peer = create(base, "node_modules", "peer", "index.d.ts");
    await expect(false, path.dirname(peer), "a package beside the resolved");
    asks(peer, "the host is asked about it");
    const installed = path.dirname(peer);
    const wanted = path.dirname(
      create(base, "node_modules", "wanted", "package.json"),
    );
    await expect(false, wanted, "a part of a package a declaration names");
    for (const { hosted, looked, named, report, watches: hears } of watches) {
      await report(1);
      if (hosted) assert.ok(hears(installed), named("it may still be written"));
      await report(Date.now() + 5_000);
      assert.ok(!hears(installed), named("nothing names it"));
      if (hosted) assert.ok(hears(wanted), named("a declaration names it"));
      looked.length = 0;
      await report(Date.now() + 5_000);
      assert.deepEqual(
        looked.filter((location) => location.startsWith(wanted)),
        [],
        named("the same members ask it for nothing (samchon/ttsc#2702)"),
      );
    }
    remove(installed);
    await expect(false, installed, "its removal");
    for (const { asked } of watches) asked.length = 0;
    create(peer);
    await expect(false, installed, "its return");
    asks(peer, "the host is asked about it again");

    // 2.
    create(nearer, ".cache", "ttsc", "entry");
    await expect(false, nearer, "only a cache");
    create(nearer, "other", "index.d.ts");
    await expect(
      false,
      path.join(nearer, "other"),
      "a package no member belongs to",
    );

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

    // 3.
    const nested = path.join(dep, "node_modules");
    create(nested, "other", "index.d.ts");
    await expect(
      false,
      nested,
      "a package no member belongs to, inside a package",
    );
    asks(
      path.join(nested, "other", "index.d.ts"),
      "the host is asked about a package of a new node_modules",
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
      for (const { named, watches: hears } of watches)
        assert.ok(!hears(unnamed), named(`${unnamed} is left`));
  } finally {
    for (const { topology } of watches) topology.close();
  }

  /**
   * Open the watches again, let a file arrive while their first build runs, and
   * another one after its report.
   */
  const race = async (
    during: () => void,
    arrives: string,
    after: () => string,
    follows: string,
  ): Promise<void> => {
    await waitPastFileTimeSlack(base);
    const building = openAll();
    try {
      for (const { builds, named, topology } of building) {
        topology.refresh(false, undefined, "reportFollows");
        assert.equal(await builds(), false, named("a build is under way"));
      }
      const read = list();
      const startedAt = Date.now();
      during();
      for (const { builds, named, topology } of building) {
        topology.refresh(true, [...read], undefined, startedAt, startedAt);
        assert.equal(await builds(), true, named(arrives));
      }
      const later = after();
      for (const { event, named } of building)
        assert.equal(await event(later), true, named(follows));
    } finally {
      for (const { topology } of building) topology.close();
    }
  };

  // 3, while a build runs.
  for (const name of ["dep", "@scope"]) remove(path.join(nearer, name));
  const empty = path.join(nearer, "@scope", "scoped");
  await race(
    () => {
      create(nearer, "dep", "index.d.ts");
      fs.mkdirSync(empty, { recursive: true });
    },
    "a nearer package created during the first build",
    () => create(empty, "index.d.ts"),
    "the declarations of a package that was empty then",
  );

  // 4.
  const unbuilt = ["dep", path.join("@scope", "scoped")].map((name) =>
    path.join(nearer, name),
  );
  for (const directory of unbuilt) {
    remove(directory);
    create(directory, "package.json");
    fs.mkdirSync(path.join(directory, "dist"));
  }
  await race(
    () => void create(unbuilt[1]!, "dist", "index.d.ts"),
    "declarations deep in a standing package during the build",
    () => create(unbuilt[0]!, "dist", "index.d.ts"),
    "declarations of a package that stood before the watch",
  );

  // No member lies in the package's own folder, only below it.
  await waitPastFileTimeSlack(base);
  const settled = openAll();
  try {
    for (const { builds, named, topology } of settled) {
      topology.refresh(false);
      assert.equal(await builds(), false, named("the listing of both"));
    }
    const own = path.join(unbuilt[0]!, "node_modules");
    const other = create(own, "other", "index.d.ts");
    for (const { asked, event, hosted, named } of settled) {
      assert.equal(await event(own), false, named("no member's package"));
      assert.equal(asked.includes(other), hosted, named("it is asked about"));
    }
    create(own, "@scope", "scoped", "index.d.ts");
    const scope = path.join(own, "@scope");
    for (const { event, named } of settled)
      assert.equal(await event(scope), true, named("a member's package"));
  } finally {
    for (const { topology } of settled) topology.close();
  }
}
