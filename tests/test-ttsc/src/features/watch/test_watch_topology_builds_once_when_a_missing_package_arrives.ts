import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { unresolvedImportPlaces } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportPlaces";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a package an import waits for starts one build when it arrives, goes
 * or is linked elsewhere, with or without declarations.
 *
 * The topology hears the directory of packages itself only where a member lies
 * below it, and asked only whether the Program's members moved. A package
 * without declarations moves none, so its arrival started no build. Where no
 * member lies there, the compiler names nothing of a package whose scope is
 * missing, and nobody heard a link that went (samchon/ttsc#2906).
 *
 * 1. Watch a project whose imports find no package, under the rules of every
 *    platform: beside a member in the directory of packages with a host that
 *    answers for the members, one that cannot, and none, and without a member
 *    there with the first two.
 * 2. Install a package without declarations, remove it and install it again: each
 *    starts one build, and a later file of it starts none.
 * 3. Create the directory of a scope, then its package: only the package starts a
 *    build. Remove the scope and create it again as a whole: one build each.
 * 4. Create an empty package, and link one to an empty directory outside the
 *    project: nothing starts. Write the file of each: one build starts.
 * 5. Remove the link, create it again and point it to another package: one build
 *    each.
 * 6. Install a package with declarations: one build starts, and an event of the
 *    declarations before that build reports starts no other. Without a member
 *    only the host that answers takes part, since a listing takes far longer
 *    than the build that supersedes it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology, trace reader and places act on real directories; the compiler's answers and the watch events are authored, and the events arrive only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations Each authored change moves what one import resolves to exactly once, or not at all, so the number of builds is known before.
 * @evidence contracts/testing.md#distinguishing-cases A whole, a scoped, a linked and an empty package; one with declarations against those without; recursive and per-directory watches; a heard directory of packages against one nothing else hears; a host that answers, one that cannot, and none. On the unrepaired code the scoped package and the link start no build where nothing else hears them.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over two test-owned trees with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_builds_once_when_a_missing_package_arrives(): Promise<void> {
  await install(true);
  await install(false);
}

/** Run every step with or without a member in the directory of packages. */
async function install(heard: boolean): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-arriving-package-"),
  );
  const root = path.join(base, "project");
  const packages = path.join(root, "node_modules");
  const write = (location: string, text = ""): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  const main = write(path.join(root, "src", "main.ts"), "export {};\n");
  const tsconfig = write(path.join(root, "tsconfig.json"), '{"files":[]}');
  fs.mkdirSync(packages);
  const present = heard
    ? [write(path.join(packages, "present", "index.d.ts"))]
    : [];
  await waitPastFileTimeSlack(base);

  const names = ["plain", "@scope/scoped", "late", "linked", "typed"];
  const folder = (name: string): string =>
    path.join(packages, ...name.split("/"));
  const declarations = (name: string): string =>
    path.join(folder(name), "index.d.ts");
  /** What the Program lists now. */
  const list = (): string[] => [
    main,
    ...present,
    ...names.map(declarations).filter((file) => fs.existsSync(file)),
  ];
  /** How the compiler looks for the packages now. */
  const trace = (): string[] =>
    names.flatMap((name) => {
      const script = path.join(folder(name), "index.js");
      const missing = (file: string): string[] =>
        fs.existsSync(file) ? [] : [`File '${file}' does not exist.`];
      const ends = (file: string): string[] => [
        `File '${file}' exists - use it as a name resolution result.`,
        `======== Module name '${name}' was successfully resolved to '${file}'. ========`,
      ];
      return [
        `======== Resolving module '${name}' from '${main}'. ========`,
        "Searching all ancestor node_modules directories for preferred extensions: TypeScript, Declaration.",
        // Without its scope the compiler names nothing of a package at all.
        ...(fs.existsSync(path.dirname(folder(name)))
          ? missing(`${folder(name)}.ts`)
          : []),
        // The compiler names nothing in a package that has no directory.
        ...(fs.existsSync(folder(name))
          ? [
              ...missing(path.join(folder(name), "package.json")),
              ...missing(declarations(name)),
              ...missing(script),
            ]
          : []),
        ...(fs.existsSync(declarations(name))
          ? ends(declarations(name))
          : fs.existsSync(script)
            ? ends(script)
            : [`======== Module name '${name}' was not resolved. ========`]),
      ];
    });
  /** What a build that reads the packages now leaves without a member. */
  const unresolved = (): string =>
    names
      .filter((name) => !fs.existsSync(declarations(name)))
      .map(
        (name) => name + fs.existsSync(path.join(folder(name), "index.js")),
      )
      .join();

  const open = (
    platform: "darwin" | "linux" | "win32",
    host: "answers" | "none" | "unknown",
  ) => {
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    let program: string[] = [];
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
              onMembershipCandidates: async () =>
                host === "unknown"
                  ? ("unknown" as const)
                  : list().join() === program.join()
                    ? ("same" as const)
                    : ("moved" as const),
            }),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      undefined,
      async () => list(),
      async () => ({
        files: list(),
        places: unresolvedImportPlaces(trace(), root, Date.now(), list()),
      }),
      { platform, streams: () => true },
    );
    const told = async (): Promise<number> => {
      await topology.whenIdle();
      for (const { invalidate, kind } of changes)
        assert.deepEqual(
          { invalidate, kind },
          { invalidate: true, kind: "compiler" },
        );
      return changes.splice(0).length;
    };
    return {
      event: (location: string): Promise<number> => {
        deliverWatchEvent(recorder.watchers, location, "rename");
        return told();
      },
      host,
      named: (message: string): string =>
        `${platform}, ${host}, ${heard ? "heard" : "unheard"}: ${message}`,
      /** Report a build that reads the project as it stands now. */
      report: (): Promise<number> => {
        program = list();
        topology.refresh(true, program, undefined, Date.now() + 5_000);
        topology.followUnresolvedImports(unresolved());
        return told();
      },
      start: (): Promise<number> => {
        topology.refresh(false);
        return told();
      },
      topology,
    };
  };

  const watches = (["linux", "darwin", "win32"] as const).flatMap((platform) =>
    (heard
      ? (["answers", "unknown", "none"] as const)
      : (["answers", "unknown"] as const)
    ).map((host) => open(platform, host)),
  );
  /** Tell every watch of one entry, and compare how many builds it asks for. */
  const expect = async (
    builds: 0 | 1,
    location: string,
    message: string,
    again?: string,
  ): Promise<void> => {
    await waitPastFileTimeSlack(base);
    for (const { event, named, report } of watches) {
      assert.equal(await event(location), builds, named(message));
      if (again !== undefined)
        assert.equal(await event(again), 0, named(`${message}, told again`));
      if (builds === 1)
        assert.equal(await report(), 0, named(`${message}, the report`));
    }
  };
  try {
    // 1.
    for (const { named, report, start } of watches) {
      assert.equal(await start(), 0, named("the first listing"));
      assert.equal(await report(), 0, named("the first report"));
    }

    // 2.
    const plain = folder("plain");
    for (const message of ["installed", "installed again"]) {
      write(path.join(plain, "package.json"), "{}\n");
      write(path.join(plain, "index.js"));
      await expect(1, plain, message);
      const later = write(path.join(plain, "later.js"));
      await expect(0, later, `${message}, a later file`);
      fs.rmSync(plain, { recursive: true });
      await expect(1, plain, `${message}, then removed`);
    }

    // 3.
    const scoped = folder("@scope/scoped");
    fs.mkdirSync(path.dirname(scoped));
    await expect(0, path.dirname(scoped), "the directory of a scope");
    write(path.join(scoped, "index.js"));
    await expect(1, scoped, "a scoped package");
    fs.rmSync(path.dirname(scoped), { recursive: true });
    await expect(
      1,
      scoped,
      "a removed scope",
      heard ? undefined : path.dirname(scoped),
    );
    write(path.join(scoped, "index.js"));
    await expect(1, path.dirname(scoped), "a scope with its package");

    // 4.
    const late = folder("late");
    fs.mkdirSync(late);
    await expect(0, late, "an empty package");
    await expect(1, write(path.join(late, "index.js")), "its file");
    const target = path.join(base, "elsewhere", "linked");
    fs.mkdirSync(target, { recursive: true });
    const link = (to: string): void =>
      fs.symlinkSync(
        to,
        folder("linked"),
        process.platform === "win32" ? "junction" : "dir",
      );
    link(target);
    await expect(0, folder("linked"), "a link to an empty package");
    await expect(
      1,
      write(path.join(target, "index.js")),
      "the file behind the link",
    );

    // 5.
    fs.unlinkSync(folder("linked"));
    await expect(1, folder("linked"), "a link that went");
    link(target);
    await expect(1, folder("linked"), "a link that came back");
    const other = path.dirname(
      write(path.join(base, "elsewhere", "other", "index.js")),
    );
    fs.unlinkSync(folder("linked"));
    link(other);
    await expect(1, folder("linked"), "a link to another package");

    // 6.
    if (!heard)
      for (const watch of watches.filter(({ host }) => host !== "answers")) {
        watch.topology.close();
        watches.splice(watches.indexOf(watch), 1);
      }
    write(path.join(folder("typed"), "package.json"), "{}\n");
    const member = write(declarations("typed"));
    await expect(1, folder("typed"), "a package with declarations", member);
  } finally {
    for (const { topology } of watches) topology.close();
  }
}
