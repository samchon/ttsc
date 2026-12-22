import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
 * Verifies the watch hears a link move through which the Program found a
 * member, wherever the link stands.
 *
 * An install of another version moves a link and leaves the old files where they
 * were. The Program names those files by their physical path, so no directory of
 * a member changed and the watch went on with the old version
 * (samchon/ttsc#2403).
 *
 * 1. Watch a project whose members came through a package link inside it, one under
 *    a scope, one beside the project, one that leads through a second link, a
 *    `node_modules` that is a link itself and a linked directory a relative
 *    import named. Each directory of links that the topology does not hear has
 *    one watcher, none is recursive, and another link in it starts nothing.
 * 2. Remove each link and create it anew with another target, as an install does:
 *    each step starts one build, though a build without the package came between
 *    them. Once the build reported the new members, moving
 *    the link back starts one again.
 * 3. Edit the file behind the moved directory link: its new target is watched.
 * 4. Remove every such member: the links are released. The directories of packages
 *    above the last source stay watched, since a declaration may still miss what
 *    appears there (samchon/ttsc#2542).
 * 5. Move a link between the start of the first build and its report. The members
 *    it reports came through the old target, and one more build starts.
 * 6. Move it again and let a later build report other members before the event
 *    arrives: the move still starts one build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real links and hears authored events only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations The authored layout fixes which links lead to members and which directories hold them.
 * @evidence contracts/testing.md#distinguishing-cases Links inside and outside the project, under a scope, behind another link, above a package and above a member's own path; an unrelated link beside them; a removal, a return and a move during a build; recursive and per-directory watches.
 * @evidence contracts/testing.md#execution-ownership One in-process topology per platform over a test-owned workspace with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_follows_the_links_its_members_came_through(): Promise<void> {
  for (const platform of ["linux", "darwin", "win32"] as const)
    await follow(platform);
}

async function follow(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-links-${platform}-`),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const root = at("packages", "app");
  const main = path.join(root, "src", "main.ts");
  const write = (location: string, text: string): void => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
  };
  const store = (name: string, version: number): string =>
    at("store", `${path.basename(name)}@${version}`, "node_modules", name);
  const links = {
    dep: path.join(root, "node_modules", "dep"),
    "@scope/scoped": path.join(root, "node_modules", "@scope", "scoped"),
    out: at("node_modules", "out"),
    extra: at("extra"),
    hop: at("hops", "hop"),
    whole: at("lib", "node_modules"),
  };
  type Name = keyof typeof links;
  const names = Object.keys(links) as Name[];
  /** What a link leads to: a package, or the directory that holds it. */
  const target = (name: Name, version: number): string =>
    name === "whole"
      ? path.dirname(store(name, version))
      : store(name, version);
  const link = (target: string, location: string): void => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  const unlink = (location: string): void =>
    process.platform === "win32"
      ? fs.rmdirSync(location)
      : fs.unlinkSync(location);

  write(main, "export {};\n");
  const tsconfig = path.join(root, "tsconfig.json");
  write(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  for (const name of names) {
    for (const version of [1, 2])
      write(
        path.join(store(name, version), "index.d.ts"),
        `export declare const version: ${version};\n`,
      );
    link(target(name, 1), links[name]);
  }
  link(links.hop, path.join(root, "node_modules", "hop"));
  const library = at("lib", "src", "index.ts");
  write(library, "export {};\n");
  await waitPastFileTimeSlack(base);

  let present: readonly Name[] = names;
  /** A package is named by its physical path, a relative import by its own. */
  const members = (): string[] => [
    main,
    ...(present.includes("whole") ? [library] : []),
    ...present
      .filter((name) => fs.existsSync(links[name]))
      .map((name) =>
        path.join(
          name === "extra"
            ? links[name]
            : fs.realpathSync.native(links[name]),
          name === "whole" ? name : "",
          "index.d.ts",
        ),
      ),
  ];
  const open = () => {
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      members,
      undefined,
      undefined,
      async () => members(),
      undefined,
      { platform, streams: () => true },
    );
    const settled = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    return {
      event: (location: string, event = "rename") => {
        deliverWatchEvent(recorder.watchers, location, event);
        return settled();
      },
      /** The watchers of the directories that hold a link. */
      holders: (): string[] => {
        const directories = new Set(Object.values(links).map(path.dirname));
        return recorder.watchers
          .filter(({ active, location }) => active && directories.has(location))
          .map(({ location, recursive }) => {
            assert.equal(recursive, false, `${location} is not recursive`);
            return location;
          })
          .sort();
      },
      settled,
      topology,
    };
  };
  const named = (message: string): string => `${platform}: ${message}`;
  const build: WatchInputChange = { invalidate: true, kind: "compiler" };
  // The recursive watch of the project hears the links inside it.
  const waited =
    platform === "win32"
      ? names.filter((name) => !links[name].startsWith(root))
      : names;

  const watch = open();
  const report = (): Promise<WatchInputChange[]> => {
    watch.topology.refresh(true, members(), undefined, Date.now() + 5_000);
    return watch.settled();
  };
  try {
    // 1.
    watch.topology.refresh(false);
    assert.deepEqual(await watch.settled(), []);
    const holders = waited.map((name) => path.dirname(links[name])).sort();
    assert.deepEqual(watch.holders(), holders, named("each has one watcher"));
    link(store("out", 2), at("node_modules", "unrelated"));
    assert.deepEqual(
      await watch.event(at("node_modules", "unrelated")),
      [],
      named("a link no member came through"),
    );

    // 2.
    for (const name of names) {
      unlink(links[name]);
      assert.deepEqual(
        await watch.event(links[name]),
        [build],
        named(`${name} is gone`),
      );
      assert.deepEqual(await report(), [], named(`built without ${name}`));
      link(target(name, 2), links[name]);
      const [first, ...rest] = await watch.event(links[name]);
      assert.deepEqual(first, build, named(`${name} is back`));
      if (name !== "extra") assert.deepEqual(rest, []);
      assert.deepEqual(await report(), [], named(`${name} is built`));
      assert.deepEqual(watch.holders(), holders);

      unlink(links[name]);
      link(target(name, 1), links[name]);
      assert.deepEqual((await watch.event(links[name]))[0], build);
      assert.deepEqual(await report(), []);
    }

    // 3.
    write(path.join(store("extra", 1), "index.d.ts"), "export {};\n");
    assert.deepEqual(
      await watch.event(path.join(store("extra", 1), "index.d.ts"), "change"),
      [{ kind: "compiler", path: path.join(links.extra, "index.d.ts") }],
      named("the directory behind the link is watched"),
    );

    // 4.
    present = [];
    assert.deepEqual(await report(), []);
    const packages = [links.dep, links["@scope/scoped"], links.out]
      .map((location) => path.dirname(location))
      .filter((directory) => holders.includes(directory))
      .sort();
    assert.deepEqual(
      watch.holders(),
      packages,
      named("no member needs a link"),
    );
  } finally {
    watch.topology.close();
  }

  // 5.
  present = names;
  await waitPastFileTimeSlack(base);
  const building = open();
  // Any platform moves any link, so each takes another one.
  const moving = (
    { darwin: "extra", linux: "hop", win32: "whole" } as const
  )[platform];
  const move = (version: number): void => {
    unlink(links[moving]);
    link(target(moving, version), links[moving]);
  };
  /** The builds no file explains. */
  const builds = async (): Promise<WatchInputChange[]> =>
    (await building.settled()).filter((change) => change.path === undefined);
  try {
    building.topology.refresh(false, undefined, "reportFollows");
    assert.deepEqual(await building.settled(), []);
    const startedAt = Date.now();
    const read = members();
    move(2);
    building.topology.refresh(true, read, undefined, startedAt, startedAt);
    assert.deepEqual(
      await builds(),
      [build],
      named(`${moving} moved during the first build`),
    );
    building.topology.refresh(true, members(), undefined, Date.now() + 5_000);
    assert.deepEqual(await building.settled(), []);

    // 6.
    const reported = [...members(), path.join(root, "src", "more", "late.ts")];
    write(reported.at(-1)!, "export {};\n");
    move(1);
    building.topology.refresh(true, reported, undefined, Date.now() + 5_000);
    assert.deepEqual(
      await builds(),
      [build],
      named(`${moving} moved before its event arrived`),
    );
  } finally {
    building.topology.close();
  }
}
