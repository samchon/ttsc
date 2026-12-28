import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies equal compiler reports avoid repeated directory probes without
 * hiding changes to the caller's array (samchon/ttsc#1974).
 *
 * Each rebuild mapped every reported file to a path key again, which probed the
 * case policy of every program directory, and listed each referenced project
 * with a compiler process.
 *
 * 1. List one member, which probes its directory. Report it again with compiler
 *    separators. Expect no new probes or repeated project root publication.
 * 2. Extend the same report array and check that the new member is watched. This
 *    report lists no plugin source: they are watched, also a directory created
 *    between their first listing and their watch (samchon/ttsc#2702).
 * 3. Edit a source of the referenced project, and assert the next refresh lists
 *    that project alone and watches what it gained.
 * 4. Change the selection, and assert the referenced project is listed again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over two real projects; compiler and directory listings, root publications and case probes counted through its supplied operations, and reported input changes, are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes which membership moved, so the listing counts, the absent probes and the heard edits are authored from it.
 * @evidence contracts/testing.md#distinguishing-cases The first listing has to probe, and an equal report must not. A report with one member more, an edited referenced source and a changed selection are separate rows.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_keeps_an_unmoved_membership_after_a_build(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-unmoved-membership-"),
  );
  const write = (name: string, text: string) => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const main = write("app/src/deep/main.ts", "export const main = 1;\n");
  const added = write("app/src/deep/added.ts", "export const added = 1;\n");
  const shared = write("lib/src/deep/shared.ts", "export const shared = 1;\n");
  const gained = write("lib/src/deep/gained.ts", "export const gained = 1;\n");
  write(
    "lib/tsconfig.json",
    JSON.stringify({ compilerOptions: { composite: true, noEmit: true } }),
  );
  const config = write(
    "app/tsconfig.json",
    JSON.stringify({
      compilerOptions: { noEmit: true },
      references: [{ path: "../lib" }],
    }),
  );
  const libraryMembers = [shared];
  const listed: string[] = [];
  let probes: string[] = [];
  let publications = 0;
  let pluginListings = 0;
  const plugin = path.dirname(write("plugin/main.go", "package main\n"));
  const nested = write("plugin/rules/rule.go", "package rules\n");
  const late = path.join(plugin, "late", "late.go");
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: path.dirname(config),
      emit: false,
      files: [],
      projectRoot: path.dirname(config),
      tsconfig: config,
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onProjectInputWatchRoots: () => ++publications,
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) => {
      // Created after the plugin was listed, and before anything hears it.
      if (location === plugin && !fs.existsSync(late))
        write("plugin/late/late.go", "package late\n");
      return recorder.openDirectoryWatch(location, recursive, listener);
    },
    recorder.openFileWatch,
    ((directory: fs.PathLike, ...args: unknown[]) => {
      if (String(directory).startsWith(plugin)) ++pluginListings;
      return Reflect.apply(fs.readdirSync, undefined, [directory, ...args]);
    }) as typeof fs.readdirSync,
    (project) => {
      const name = path.basename(path.dirname(project.path));
      listed.push(name);
      return name === "lib" ? libraryMembers : [main];
    },
    (operations) => {
      const observe = createCaseSensitivityObservations(operations);
      return (directory) => {
        probes.push(directory);
        return observe(directory);
      };
    },
  );
  const refresh = async (members: string[]) => {
    listed.length = 0;
    probes = [];
    topology.refresh(true, members);
    await topology.whenIdle();
  };
  const heard = async (file: string, text = "export const more = 1;\n") => {
    changes.length = 0;
    fs.appendFileSync(file, text);
    deliverWatchEvent(recorder.watchers, file, "change");
    await topology.whenIdle();
    return changes.some((change) => "path" in change && change.path === file);
  };
  try {
    topology.refresh(false, [main]);
    await topology.whenIdle();
    assert.ok(
      probes.includes(path.dirname(main)),
      "the first listing probes the directory of its source",
    );
    topology.setProjectInputs({
      root,
      files: [write("data.txt", "data")],
      globs: [],
    });
    await topology.whenIdle();
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    const registered = publications;
    assert.ok(registered > 0);

    // 1. The compiler host uses slashes even after a native listing on Windows.
    const report = [main.split(path.sep).join("/")];
    await refresh(report);
    await refresh(report);
    assert.equal(
      publications,
      registered,
      "stable project roots stay registered",
    );
    assert.equal(listed.length, 0);
    assert.deepEqual(
      probes.filter((directory) =>
        directory.split(path.sep).some((name) => name === "src"),
      ),
      [],
      "no program directory is probed again",
    );

    // 2. A moved report is applied.
    assert.notEqual(pluginListings, 0);
    pluginListings = 0;
    report.push(added);
    await refresh(report);
    assert.ok(
      publications > registered,
      "new membership reconciles project roots",
    );
    assert.equal(listed.length, 0);
    assert.equal(
      pluginListings,
      0,
      "no report lists the plugin's sources (samchon/ttsc#2702)",
    );
    assert.ok(await heard(added), "the gained member is watched");
    assert.ok(await heard(late), "and so is what the first listing missed");
    assert.ok(await heard(nested), "and so are the plugin's sources");

    // 3. A referenced project is listed again once its own source moved.
    assert.ok(await heard(shared));
    libraryMembers.push(gained);
    await refresh([main, added]);
    assert.deepEqual(listed, ["lib"]);
    assert.ok(await heard(gained), "what the project gained is watched");

    // 4. A changed selection asks again.
    await refresh([main, added]);
    await refresh([main, added]);
    assert.equal(listed.length, 0);
    write(
      "lib/tsconfig.json",
      JSON.stringify({
        compilerOptions: { composite: true, noEmit: true, strict: true },
      }),
    );
    assert.ok(await heard(path.join(root, "lib", "tsconfig.json"), "\n"));
    await refresh([main, added]);
    assert.ok(listed.includes("lib"));
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
