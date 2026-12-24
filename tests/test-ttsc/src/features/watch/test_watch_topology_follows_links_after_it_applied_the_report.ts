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
 * Verifies a report does not wait for the links of its members, and that what
 * moves until they are followed is still told.
 *
 * Following them took a good part of the first report of a watch, though no
 * answer of the report depends on it (samchon/ttsc#2894).
 *
 * 1. Report a member found through a package link. The directory of the link has
 *    no watcher when the call returns and one when the topology is idle.
 * 2. Move the link in between: one build starts, and neither the late event nor
 *    the report of that build starts another.
 * 3. Create a package nearer to the source in between and deliver its event: one
 *    build starts.
 * 4. Close the topology in between: no watcher opens.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real links and opens its watches through a recorded backend.
 * @evidence contracts/testing.md#independent-expectations The authored layout names the one directory of links, and the build that reported the member read the first target.
 * @evidence contracts/testing.md#distinguishing-cases Nothing, a moved link, a nearer package with its event, and an end, each between the report and the next turn.
 * @evidence contracts/testing.md#execution-ownership One in-process topology per case over a test-owned workspace; no compiler or native watcher starts.
 */
export async function test_watch_topology_follows_links_after_it_applied_the_report(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-late-links-"),
  );
  const root = path.join(base, "app");
  const main = path.join(root, "src", "main.ts");
  const link = path.join(base, "node_modules", "dep");
  const target = (version: number): string =>
    path.join(base, "store", `dep-${version}`);
  TestProject.writeFiles(base, {
    "app/src/main.ts": "export {};\n",
    "app/tsconfig.json": JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["src"],
    }),
    "store/dep-1/index.d.ts": "export {};\n",
    "store/dep-2/index.d.ts": "export {};\n",
  });
  fs.mkdirSync(path.dirname(link));
  const install = (version: number): void =>
    fs.symlinkSync(
      target(version),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
  const uninstall = (): void =>
    process.platform === "win32" ? fs.rmdirSync(link) : fs.unlinkSync(link);
  install(1);
  const nearer = path.join(root, "node_modules");
  /** What the compiler would list: it takes the package nearest to the source. */
  const members = (): string[] => {
    const closest = path.join(nearer, "dep");
    return [
      main,
      path.join(
        fs.realpathSync.native(fs.existsSync(closest) ? closest : link),
        "index.d.ts",
      ),
    ];
  };

  /** Report a first build, and play a case before the topology's next turn. */
  const report = async (
    play: (watch: {
      deliver: (location: string) => void;
      /** What was told since it was last asked, once nothing waits. */
      told: () => Promise<WatchInputChange[]>;
      topology: WatchTopology;
      watched: () => boolean;
    }) => Promise<void>,
  ): Promise<void> => {
    await waitPastFileTimeSlack(base);
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
      },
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
      { platform: "linux", streams: () => true },
    );
    const told = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    const watched = (): boolean =>
      recorder.watchers.some(
        ({ active, location }) => active && location === path.dirname(link),
      );
    try {
      topology.refresh(false, undefined, "reportFollows");
      assert.deepEqual(await told(), []);
      const startedAt = Date.now();
      topology.refresh(true, members(), undefined, startedAt, startedAt);
      assert.equal(watched(), false, "the report waits for no link");
      await play({
        deliver: (location) =>
          deliverWatchEvent(recorder.watchers, location, "rename"),
        told,
        topology,
        watched,
      });
    } finally {
      topology.close();
    }
  };
  const build: WatchInputChange = { invalidate: true, kind: "compiler" };

  // 1.
  await report(async ({ told, watched }) => {
    assert.deepEqual(await told(), []);
    assert.equal(watched(), true, "the link is followed");
  });

  // 2.
  await report(async ({ deliver, told, topology }) => {
    uninstall();
    install(2);
    assert.deepEqual(await told(), [build], "the link moved");
    deliver(link);
    assert.deepEqual(await told(), [], "its event arrives late");
    topology.refresh(true, members(), undefined, Date.now() + 5_000);
    assert.deepEqual(await told(), [], "that build read it");
  });

  // 3.
  await report(async ({ deliver, told }) => {
    TestProject.writeFiles(nearer, { "dep/index.d.ts": "export {};\n" });
    deliver(nearer);
    assert.deepEqual(await told(), [build], "a nearer package came");
  });
  fs.rmSync(nearer, { recursive: true });

  // 4.
  await report(async ({ topology, watched }) => {
    topology.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(watched(), false, "an ended watch follows nothing");
  });
}
