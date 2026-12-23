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
 * Verifies the roots a config declares outside its project are heard while no
 * build and no listing has named the project's members.
 *
 * A config that selects no file yet fails the first build and the listing after
 * it. The watch then heard the project's own directory alone, so the source
 * that would repair it, created outside, started nothing (samchon/ttsc#2454).
 *
 * 1. Fail the first build and its listing over a config that includes an empty
 *    directory, a missing one and two files outside, one of them missing:
 *    nothing starts.
 * 2. Create a source in the empty directory, create the missing file, edit the
 *    present one and create the missing directory: each starts one build, whose
 *    failure starts no other.
 * 3. Create a source in the directory that appeared: one build starts.
 * 4. Edit an included source without an event while the first build runs: its
 *    failure starts one build.
 * 5. Let the next build report its members: the included directories stay watched,
 *    whether or not they hold a member (samchon/ttsc#2615).
 * 6. Inside a project whose watches hear one directory each, write a source while
 *    the first build runs: its failure starts one build. The sources of a
 *    hidden directory, a package, an output and ttsc's cache start none, and
 *    those directories get no watcher. The members' report closes the one
 *    outside the `include`.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology looks at real directories and hears authored events only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations The authored config fixes which places outside the project hold roots.
 * @evidence contracts/testing.md#distinguishing-cases A present and a missing directory, a present and a missing file, an event and an edit during the build, on the recursive and the per-directory backends.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over a test-owned workspace with recorded subscriptions; the listing's failure is authored and no process starts.
 */
export async function test_watch_topology_waits_for_declared_roots_outside_an_unlisted_project(): Promise<void> {
  for (const platform of ["linux", "darwin", "win32"] as const)
    await wait(platform);
  await walk();
}

/** What is watched inside the project where a watch hears one directory. */
async function walk(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-unlisted-walk-"),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const heard = [at("src"), at("src", "deep"), at("src", "side"), at("tools")];
  const passed = [
    at(".hidden"),
    at("node_modules", "pkg"),
    at("lib"),
    at("build-cache"),
  ];
  for (const directory of [...heard, ...passed])
    fs.mkdirSync(directory, { recursive: true });
  const tsconfig = at("tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { outDir: "lib" }, include: ["src"] }),
  );
  await waitPastFileTimeSlack(root);

  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const watched = (location: string): boolean =>
    recorder.watchers.some(
      (watcher) => watcher.active && watcher.location === location,
    );
  for (const written of [passed, heard.slice(1, 2)]) {
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      {
        cacheDir: at("build-cache"),
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig,
      },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async () => "unknown",
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => {
        throw new Error("no inputs were found");
      },
      undefined,
      undefined,
      undefined,
      undefined,
      { platform: "linux", streams: () => true },
    );
    try {
      topology.refresh(false, undefined, "reportFollows");
      await topology.whenIdle();
      // No event names these: nothing watches their directories yet.
      const sources = written.map((directory) => path.join(directory, "a.ts"));
      for (const file of sources) fs.writeFileSync(file, "export {};\n");
      assert.throws(
        () => topology.refresh(true, undefined, "reportFailed"),
        /no inputs were found/,
      );
      await topology.whenIdle();
      assert.deepEqual(
        changes.splice(0),
        written === passed ? [] : [{ invalidate: true, kind: "compiler" }],
      );
      for (const directory of heard)
        assert.ok(watched(directory), `${directory} is watched`);
      for (const directory of passed)
        assert.ok(!watched(directory), `${directory} is passed over`);
      if (written === passed) continue;

      topology.refresh(true, sources, undefined, Date.now() + 5_000);
      await topology.whenIdle();
      assert.deepEqual(changes, []);
      assert.ok(watched(at("src", "deep")), "a member's directory stays");
      assert.ok(watched(at("src", "side")), "one without a member stays");
      assert.ok(!watched(at("tools")), "one no pattern reaches is left");
    } finally {
      topology.close();
    }
  }
}

async function wait(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-declared-roots-${platform}-`),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const write = (location: string, text = "export {};\n"): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  const root = at("app");
  const present = write(at("entries", "present.ts"));
  const tsconfig = write(
    at("app", "tsconfig.json"),
    JSON.stringify({
      files: ["../entries/present.ts", "../extra/missing.ts"],
      include: ["../shared/src", "../later/src/**/*"],
    }),
  );
  for (const name of ["shared/src", "extra"])
    fs.mkdirSync(at(...name.split("/")), { recursive: true });
  await waitPastFileTimeSlack(base);

  const named = (message: string): string => `${platform}: ${message}`;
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
        onMembershipCandidates: async () => "unknown",
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => {
        throw new Error("no inputs were found");
      },
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => true },
    );
    const settled = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    return {
      event: (location: string) => {
        deliverWatchEvent(recorder.watchers, location, "rename");
        return settled();
      },
      /** The build ends without a report, and so does the listing after it. */
      fail: () => {
        assert.throws(
          () => topology.refresh(true, undefined, "reportFailed"),
          /no inputs were found/,
        );
        return settled();
      },
      /** The directories watched outside the project. */
      outside: () =>
        recorder.watchers
          .filter(
            ({ active, location }) =>
              active &&
              location !== root &&
              !location.startsWith(root + path.sep),
          )
          .map(({ location }) => location),
      settled,
      topology,
    };
  };
  const build = (changes: WatchInputChange[], message: string): void => {
    assert.equal(changes.length, 1, named(message));
    assert.ok(
      changes[0]!.kind === "compiler" && changes[0]!.invalidate === true,
      named(message),
    );
  };

  const watch = open();
  try {
    // 1.
    watch.topology.refresh(false, undefined, "reportFollows");
    assert.deepEqual(await watch.settled(), []);
    assert.deepEqual(await watch.fail(), [], named("nothing changed"));

    // 2.
    const repairs: [message: string, location: string, change: () => void][] = [
      [
        "a source in an included directory",
        at("shared", "src", "a.ts"),
        () => write(at("shared", "src", "a.ts")),
      ],
      [
        "a missing file",
        at("extra", "missing.ts"),
        () => write(at("extra", "missing.ts")),
      ],
      [
        "an edit of a present file",
        present,
        () => write(present, "export const edited = 1;\n"),
      ],
      [
        "a missing directory",
        at("later"),
        () => fs.mkdirSync(at("later", "src"), { recursive: true }),
      ],
    ];
    for (const [message, location, change] of repairs) {
      change();
      build(await watch.event(location), message);
      assert.deepEqual(
        await watch.fail(),
        [],
        named(`${message} builds once however often the build fails`),
      );
    }

    // 3.
    build(
      await watch.event(write(at("later", "src", "b.ts"))),
      "a source in a directory that appeared",
    );
  } finally {
    watch.topology.close();
  }

  // 4.
  await waitPastFileTimeSlack(base);
  const building = open();
  try {
    building.topology.refresh(false, undefined, "reportFollows");
    assert.deepEqual(await building.settled(), []);
    const shared = write(at("shared", "src", "a.ts"), "export const a = 1;\n");
    build(await building.fail(), "an edit the failed build may have missed");

    // 5.
    assert.notDeepEqual(building.outside(), []);
    building.topology.refresh(true, [shared], undefined, Date.now() + 5_000);
    assert.deepEqual(await building.settled(), []);
    for (const directory of ["shared", "later"])
      assert.ok(
        building.outside().includes(at(directory, "src")),
        named(`an included directory stays watched: ${building.outside()}`),
      );
  } finally {
    building.topology.close();
  }
}
