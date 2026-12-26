import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies the watch follows a source tree through links and through the
 * replacement of its directories, under the watches of every platform.
 *
 * A recursive Windows watcher hears nothing behind a junction, so an edit there
 * started no build (#2230). An inotify watch stays with the directory it was
 * opened on, so once another directory took its place, no edit in the new one
 * started a build (#2233). Either way the watch looked healthy.
 *
 * 1. Watch a source tree with a linked directory whose target is outside the
 *    project, and a plugin source tree. Edit a file behind the link and require
 *    one change under its declared path. Move another directory into the place
 *    of a watched one. Its file has other bytes under the same name, so it is
 *    one change. Edit the new file.
 * 2. Point the link at another directory. The old target is released, the file
 *    behind it is one change, and an edit in the new target is another. Put a
 *    link in the place of the ordinary directory: the file behind it is one
 *    change, and an edit in its target is another.
 * 3. Replace a directory of the plugin source. Deliver the same events again with
 *    nothing replaced. No watcher opens or closes and nothing is reported.
 * 4. Put a link in a directory's place while the watch above it ends instead of
 *    naming it. The next report asks for the case policies again and watches
 *    the link's target. End the watch of a plugin source twice without an event
 *    in between, with a listing after the first end. The next report opens it
 *    again, and so does its next end. Withdraw the input and register the same
 *    path again without a build. Its first failure gets a new retry (#3199).
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology plans its watchers over real links and renamed directories, and authored events reach it only through a watcher it holds at that moment.
 * @evidence contracts/testing.md#independent-expectations The created layout fixes which physical directories need a watcher and which declared path each edit belongs to; a stub listing supplies the authored members.
 * @evidence contracts/testing.md#distinguishing-cases Recursive and per-directory watches run every step on every system: a target outside the project against an ordinary subdirectory, a replaced directory against one only named again, a retargeted link against an untouched one, and a directory that becomes a link.
 * @evidence contracts/testing.md#execution-ownership One in-process topology per platform and one whose watches end, each over a test-owned directory with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_follows_links_and_replaced_directories(): Promise<void> {
  for (const platform of ["win32", "linux", "darwin"] as const)
    await follow(platform);
  await end();
}

/** Replace a directory by a link while the watch that would name it ends. */
async function end(): Promise<void> {
  const base = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-ended-link-"),
  );
  const root = path.join(base, "project");
  const source = path.join(root, "src");
  const feature = path.join(source, "feature", "value.ts");
  const target = path.join(base, "target");
  const members = [path.join(source, "main.ts"), feature];
  const plugin = path.join(base, "plugin");
  for (const file of [
    ...members,
    path.join(target, "value.ts"),
    path.join(plugin, "rule.go"),
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export {};\n", "utf8");
  }
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, JSON.stringify({ include: ["src"] }), "utf8");

  const asked: string[] = [];
  const errors: string[] = [];
  const changes: WatchInputChange[] = [];
  const backend = authorDirectoryWatches();
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => errors.push((error as Error).message),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    backend.open,
    recordWatchers(watchDirectoryThroughFsWatch).openFileWatch,
    fs.readdirSync,
    () => members,
    () => {
      const observe = createCaseSensitivityObservations();
      return (directory) => {
        asked.push(directory);
        return observe(directory);
      };
    },
    undefined,
    undefined,
    undefined,
    // One recursive watch hears the whole project, except behind a link.
    { platform: "win32", streams: () => true },
  );
  const active = () => backend.watches.filter((watch) => watch.active);
  const report = async (): Promise<void> => {
    asked.length = 0;
    topology.refresh(true, members, undefined, Date.now() + 5_000);
    await topology.whenIdle();
    changes.length = 0;
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    // The first report asks what the members' directories hold from then on.
    await report();
    await report();
    assert.ok(!asked.includes(source), "a held directory is not asked again");

    fs.renameSync(path.dirname(feature), path.join(base, "gone"));
    fs.symlinkSync(
      target,
      path.dirname(feature),
      process.platform === "win32" ? "junction" : "dir",
    );
    for (const watch of active()) {
      assert.ok(!watch.location.startsWith(target));
      watch.fail(new Error("ended"));
    }
    assert.ok(errors.length !== 0 && errors.every((text) => text === "ended"));
    await report();
    assert.ok(asked.includes(source), "its case policy is asked again");
    const behind = active().find(({ location }) => location === target);
    assert.ok(behind !== undefined, "the target of the link is watched");
    fs.writeFileSync(feature, "export const edited = 1;\n", "utf8");
    behind.listener("change", path.basename(feature));
    await topology.whenIdle();
    assert.deepEqual(changes, [{ kind: "compiler", path: feature }]);

    // 4.
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    const listens = () => active().find(({ location }) => location === plugin);
    const reopens = async (): Promise<boolean> => {
      listens()!.fail(new Error("ended"));
      await topology.whenIdle();
      return listens() !== undefined;
    };
    assert.equal(await reopens(), true);
    topology.refresh(true);
    await topology.whenIdle();
    assert.equal(await reopens(), false);
    await report();
    assert.ok(
      listens() !== undefined,
      "a build opens the plugin's watch again",
    );
    assert.equal(await reopens(), true, "a build ends the wait");
    topology.setExtraInputs([]);
    await topology.whenIdle();
    assert.equal(listens(), undefined);
    topology.setExtraInputs([plugin]);
    await topology.whenIdle();
    assert.ok(listens());
    assert.equal(
      await reopens(),
      true,
      "a retired watch consumed the next registration's retry",
    );
    assert.equal(await reopens(), false, "a continuous failure still waits");
  } finally {
    topology.close();
    assert.deepEqual(active(), []);
  }
}

/** Run every step under one platform's watches. */
async function follow(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const base = fs.realpathSync.native(
    TestProject.tmpdir(`ttsc-watch-replaced-${platform}-`),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const write = (location: string, value: number): void => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, `export const value = ${value};\n`, "utf8");
  };
  const root = at("project");
  const main = at("project", "src", "main.ts");
  const linked = at("project", "src", "linked", "value.ts");
  const feature = at("project", "src", "feature", "value.ts");
  const plugin = at("plugin", "rules", "rule.go");
  write(main, 1);
  write(feature, 1);
  write(at("shared", "value.ts"), 1);
  write(at("other", "value.ts"), 2);
  write(at("prepared", "value.ts"), 2);
  write(at("behind", "value.ts"), 5);
  write(plugin, 1);
  write(at("rules", "rule.go"), 2);
  fs.writeFileSync(at("plugin", "go.mod"), "module plugin\n", "utf8");
  const link = (target: string, member: string): void =>
    fs.symlinkSync(
      at(target),
      path.dirname(member),
      process.platform === "win32" ? "junction" : "dir",
    );
  link("shared", linked);
  const tsconfig = at("project", "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    "utf8",
  );

  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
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
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => [main, linked, feature],
    undefined,
    undefined,
    undefined,
    undefined,
    { platform, streams: () => true },
  );
  const active = (): IRecordedWatcher[] =>
    watchers.filter((watcher) => watcher.active);
  const reported = async (
    entry: string,
    event: "change" | "rename",
  ): Promise<WatchInputChange[]> => {
    deliverWatchEvent(watchers, entry, event);
    await topology.whenIdle();
    return changes.splice(0);
  };
  const edited = (location: string): WatchInputChange[] => [
    { kind: "compiler", path: location },
  ];
  const named = (message: string): string => `${platform}: ${message}`;
  try {
    topology.refresh(false);
    topology.setExtraInputs([at("plugin")]);
    await topology.whenIdle();
    assert.deepEqual(changes, []);

    write(at("shared", "value.ts"), 3);
    assert.deepEqual(
      await reported(at("shared", "value.ts"), "change"),
      edited(linked),
      named("an edit behind the link is heard"),
    );

    // A watcher opened on the directory itself is dead once another directory
    // stands there, though a recorded one would still deliver by path.
    const replace = (directory: string, by: string): (() => void) => {
      const opened = active().filter(({ location }) => location === directory);
      fs.renameSync(directory, at(`${path.basename(by)}-gone`));
      fs.renameSync(by, directory);
      return () => {
        assert.ok(opened.every((watcher) => watcher.active === false));
        assert.equal(
          active().filter(({ location }) => location === directory).length,
          opened.length,
          named(`${directory} is watched anew`),
        );
      };
    };
    const featureRenewed = replace(path.dirname(feature), at("prepared"));
    assert.deepEqual(
      await reported(path.dirname(feature), "rename"),
      edited(feature),
      named("a file moved into place with its directory is compared"),
    );
    featureRenewed();
    write(feature, 3);
    assert.deepEqual(
      await reported(feature, "change"),
      edited(feature),
      named("the directory that took the place is watched"),
    );

    if (process.platform === "win32") fs.rmdirSync(path.dirname(linked));
    else fs.unlinkSync(path.dirname(linked));
    link("other", linked);
    assert.deepEqual(
      await reported(path.dirname(linked), "rename"),
      // A member was named through the link, so the Program is loaded again.
      [...edited(linked), { invalidate: true, kind: "compiler" }],
      named("a retargeted link brings the file behind it"),
    );
    assert.deepEqual(
      active().filter(({ location }) => location.startsWith(at("shared"))),
      [],
      named("the old target is released"),
    );
    write(at("other", "value.ts"), 4);
    assert.deepEqual(
      await reported(at("other", "value.ts"), "change"),
      edited(linked),
      named("the new target is watched"),
    );

    fs.renameSync(path.dirname(feature), at("feature-gone"));
    link("behind", feature);
    assert.deepEqual(
      await reported(path.dirname(feature), "rename"),
      edited(feature),
      named("a link in a directory's place brings the file behind it"),
    );
    write(at("behind", "value.ts"), 6);
    assert.deepEqual(
      await reported(at("behind", "value.ts"), "change"),
      edited(feature),
      named("the target of the new link is watched"),
    );

    const pluginRenewed = replace(path.dirname(plugin), at("rules"));
    const pluginChanges = await reported(path.dirname(plugin), "rename");
    pluginRenewed();
    assert.notEqual(pluginChanges.length, 0);
    assert.ok(pluginChanges.every(({ kind }) => kind === "plugin"));
    write(plugin, 3);
    assert.deepEqual(
      await reported(plugin, "change"),
      [{ kind: "plugin", path: plugin }],
      named("a replaced directory of the plugin source is watched"),
    );

    const held = active();
    for (const location of [feature, linked, plugin].map(path.dirname))
      assert.deepEqual(await reported(location, "rename"), []);
    assert.deepEqual(active(), held, named("nothing was replaced"));
  } finally {
    topology.close();
    assert.deepEqual(active(), []);
  }
}
