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
 * Verifies the watch hears a package appear nearer to a source than the copy
 * the Program resolved.
 *
 * Resolution prefers the nearest `node_modules`. The Program had no member in a
 * nearer one, so nothing heard it and the watch went on with the farther copy
 * (samchon/ttsc#2418).
 *
 * 1. Watch a project whose two packages, one of them scoped, lie in the
 *    `node_modules` of the workspace.
 * 2. Create a `node_modules` in the project with a cache and an unrelated package:
 *    nothing starts.
 * 3. Create each package in it: one build starts for each.
 * 4. Nest an unrelated package in the first package's own folder, then the other
 *    member package: only that one starts a build (samchon/ttsc#2447).
 * 5. Create a package in a nearer `node_modules` that exists already while a build
 *    runs: its report starts one more build.
 * 6. Create the other package there afterwards: one build starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology looks at real directories and hears authored events only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations Node's resolution order fixes which copy wins.
 * @evidence contracts/testing.md#distinguishing-cases A cache and an unrelated package beside both packages; a new and an existing `node_modules`; an event and a build that raced it; recursive and per-directory watches.
 * @evidence contracts/testing.md#execution-ownership One in-process topology per platform over a test-owned workspace with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_waits_for_a_package_nearer_than_the_resolved_one(): Promise<void> {
  for (const platform of ["linux", "darwin", "win32"] as const)
    await wait(platform);
}

async function wait(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir(`ttsc-watch-nearer-${platform}-`),
  );
  const root = path.join(base, "packages", "app");
  const nearer = path.join(root, "node_modules");
  const create = (location: string): void => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, "export {};\n", "utf8");
  };
  const tsconfig = path.join(root, "tsconfig.json");
  const members = [
    path.join(root, "src", "main.ts"),
    path.join(base, "node_modules", "dep", "index.d.ts"),
    path.join(base, "node_modules", "@scope", "scoped", "index.d.ts"),
  ];
  for (const member of members) create(member);
  fs.writeFileSync(tsconfig, JSON.stringify({ include: ["src"] }), "utf8");
  await waitPastFileTimeSlack(base);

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
      () => members,
      undefined,
      undefined,
      async () => members,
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
      settled,
      topology,
    };
  };
  const build: WatchInputChange = { invalidate: true, kind: "compiler" };
  const named = (message: string): string => `${platform}: ${message}`;

  const watch = open();
  try {
    // 1.
    watch.topology.refresh(false);
    assert.deepEqual(await watch.settled(), []);

    // 2.
    create(path.join(nearer, ".cache", "ttsc", "entry"));
    assert.deepEqual(await watch.event(nearer), [], named("only a cache"));
    create(path.join(nearer, "other", "index.d.ts"));
    assert.deepEqual(
      await watch.event(path.join(nearer, "other")),
      [],
      named("a package no member belongs to"),
    );

    // 3.
    create(path.join(nearer, "dep", "index.d.ts"));
    assert.deepEqual(
      await watch.event(path.join(nearer, "dep")),
      [build],
      named("a nearer package"),
    );
    create(path.join(nearer, "@scope", "scoped", "index.d.ts"));
    assert.deepEqual(
      await watch.event(path.join(nearer, "@scope")),
      [build],
      named("a nearer scoped package"),
    );

    // 4.
    const nested = path.join(base, "node_modules", "dep", "node_modules");
    create(path.join(nested, "other", "index.d.ts"));
    assert.deepEqual(
      await watch.event(nested),
      [],
      named("a package no member belongs to, inside a package"),
    );
    create(path.join(nested, "@scope", "scoped", "index.d.ts"));
    assert.deepEqual(
      await watch.event(path.join(nested, "@scope")),
      [build],
      named("a package nested inside another one"),
    );
    fs.rmSync(nested, { recursive: true });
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
    assert.deepEqual(await building.settled(), []);
    const startedAt = Date.now();
    create(path.join(nearer, "dep", "index.d.ts"));
    building.topology.refresh(true, members, undefined, startedAt, startedAt);
    assert.deepEqual(
      await building.settled(),
      [build],
      named("a nearer package created during the first build"),
    );

    // 6.
    create(path.join(nearer, "@scope", "scoped", "index.d.ts"));
    assert.deepEqual(
      await building.event(path.join(nearer, "@scope")),
      [build],
      named("a nearer package beside another one"),
    );
  } finally {
    building.topology.close();
  }
}
