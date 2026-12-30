import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { mergeProjectInputSnapshots } from "../../../../../packages/ttsc/src/compiler/internal/build/mergeProjectInputSnapshots";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an entry of a reload directory reloads the selection only if the
 * contributor counts it (samchon/ttsc#2146).
 *
 * Any file created beside a config discarded the resident host, because the
 * directory's whole listing stood for the resolutions that went through it.
 *
 * 1. Publish a config directory and a `node_modules` directory with the names that
 *    count in them. Create and delete other entries, also one that a declared
 *    glob matches: nothing is reported as configuration, and neither directory
 *    is listed.
 * 2. Create and delete a counted entry, and retarget a counted link: each is one
 *    configuration change.
 * 3. Create an uncounted entry together with a counted one and deliver only the
 *    uncounted name: the change is still reported, not under that name.
 * 4. Publish the directory again by a contributor that needs it whole: the log
 *    file counts again, and the directory is listed.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over real files; the changes it reports and the directories it lists are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The test authors which names count and which entry each step touches, so every expected report follows from the step.
 * @evidence contracts/testing.md#distinguishing-cases Counted and uncounted entries share both directories; creation, deletion, a link retarget, a glob member, a wrongly attributed event and a directory that counts whole are separate steps.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_reloads_only_for_entries_a_reload_directory_counts(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-reload-entries-"),
  );
  const modules = path.join(root, "node_modules");
  const at = (...names: string[]): string => path.join(root, ...names);
  for (const directory of ["src", "node_modules/first", "node_modules/second"])
    fs.mkdirSync(at(directory), { recursive: true });
  fs.writeFileSync(at("src", "main.ts"), "export const a = 1;\n");
  fs.writeFileSync(
    at("tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  const linkTo = (target: string): void => {
    fs.rmSync(at("node_modules", "dep"), { force: true, recursive: true });
    fs.symlinkSync(
      at("node_modules", target),
      at("node_modules", "dep"),
      "junction",
    );
  };
  linkTo("first");

  const changes: WatchInputChange[] = [];
  const listed: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: at("tsconfig.json"),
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
    ((location: string, options: never) => {
      listed.push(path.resolve(location));
      return fs.readdirSync(location, options);
    }) as typeof fs.readdirSync,
    () => [at("src", "main.ts")],
  );
  const publish = (
    reloadDirectoryEntries: Record<string, string[]> | undefined,
    globs: string[] = [],
  ): void =>
    topology.setProjectInputs(
      mergeProjectInputSnapshots(root, [
        {
          files: [],
          globs,
          reloadDirectories: [root, modules],
          reloadFiles: [],
          ...(reloadDirectoryEntries === undefined
            ? {}
            : { reloadDirectoryEntries }),
          root,
        },
      ]),
    );
  const counted = {
    [modules]: ["dep"],
    [root]: ["lint.config.ts", "node_modules"],
  };
  // Deliver one event and return what it reported.
  const event = async (
    location: string,
    type: "change" | "rename" = "rename",
  ): Promise<[string, string | undefined][]> => {
    changes.length = 0;
    listed.length = 0;
    deliverWatchEvent(recorder.watchers, location, type);
    await topology.whenIdle();
    return changes.map((change) => [
      change.kind,
      change.path === undefined
        ? undefined
        : path.relative(root, change.path).replaceAll("\\", "/"),
    ]);
  };
  const lists = (): string[] =>
    listed.filter((directory) => directory === root || directory === modules);
  try {
    topology.refresh(false);
    publish(counted, [path.join(root, "*.md").replaceAll("\\", "/")]);
    await topology.whenIdle();

    // 1. Entries nobody probes.
    for (const unrelated of [
      at("debug.log"),
      at("scratch.ts"),
      at("node_modules", "unrelated"),
    ]) {
      fs.writeFileSync(unrelated, "");
      assert.deepEqual(await event(unrelated), [], `${unrelated} appeared`);
      assert.deepEqual(lists(), [], "named entries need no listing");
      fs.rmSync(unrelated);
      assert.deepEqual(await event(unrelated), [], `${unrelated} left`);
      assert.deepEqual(lists(), [], "named entries need no listing");
    }
    fs.writeFileSync(at("notes.md"), "");
    assert.deepEqual(
      (await event(at("notes.md"))).map(([kind]) => kind),
      ["project"],
      "a declared document beside the config is data",
    );

    // 2. Entries a resolver probes.
    const config = at("lint.config.ts");
    fs.writeFileSync(config, "");
    assert.deepEqual(await event(config), [["config", "lint.config.ts"]]);
    fs.rmSync(config);
    assert.deepEqual(await event(config), [["config", "lint.config.ts"]]);
    linkTo("second");
    assert.deepEqual(
      (await event(at("node_modules", "dep"))).map(([kind]) => kind),
      ["config"],
      "another package answers the name now",
    );

    // 3. An event that names the wrong entry.
    fs.writeFileSync(at("debug.log"), "");
    fs.writeFileSync(config, "");
    const wrong = await event(at("debug.log"));
    assert.deepEqual(
      wrong.map(([kind]) => kind),
      ["config"],
      "the counted entry is not lost",
    );
    assert.notEqual(wrong[0]![1], "debug.log", "nor blamed on the log file");
    fs.rmSync(config);
    await event(config);
    fs.rmSync(at("debug.log"));
    await event(at("debug.log"));

    // 4. A contributor that names nothing needs every entry.
    publish(undefined);
    await topology.whenIdle();
    fs.writeFileSync(at("debug.log"), "");
    assert.deepEqual(await event(at("debug.log")), [["config", "debug.log"]]);
    assert.ok(lists().includes(root), "a whole directory is listed");
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
