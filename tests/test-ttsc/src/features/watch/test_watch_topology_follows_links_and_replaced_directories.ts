import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch follows a source tree through links and through the
 * replacement of its directories.
 *
 * A recursive Windows watcher hears nothing behind a junction, so an edit there
 * started no build (#2230). An inotify watch stays with the directory it was
 * opened on, so once another directory took its place, no edit in the new one
 * started a build (#2233). Either way the watch looked healthy.
 *
 * 1. Watch a source tree with a linked directory whose target is outside the
 *    project, and a plugin source tree. Edit a file behind the link and require
 *    one change under its declared path.
 * 2. Move another directory into the place of a watched one. Its file has other
 *    bytes under the same name, so it is one change. Edit the new file.
 * 3. Point the link at another directory. The old target is released, the file
 *    behind it is one change, and an edit in the new target is another.
 * 4. Do the same to a directory of the plugin source.
 * 5. Deliver the same events again with nothing replaced. No watcher opens or
 *    closes and nothing is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology plans its watchers over real links and renamed directories, and authored events reach it only through a watcher it holds at that moment.
 * @evidence contracts/testing.md#independent-expectations The created layout fixes which physical directories need a watcher and which declared path each edit belongs to; a stub listing supplies the authored members.
 * @evidence contracts/testing.md#distinguishing-cases A target outside the project against an ordinary subdirectory, a replaced directory against one only named again, and a retargeted link against an untouched one. On the unrepaired code no watcher hears step 1 on Windows, and step 2 reports nothing on any platform.
 * @evidence contracts/testing.md#execution-ownership One in-process topology over a test-owned directory with recorded subscriptions; no compiler or native watcher starts.
 */
export const test_watch_topology_follows_links_and_replaced_directories =
  async (): Promise<void> => {
    const base = fs.realpathSync.native(
      TestProject.tmpdir("ttsc-watch-replaced-"),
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
    write(plugin, 1);
    write(at("rules", "rule.go"), 2);
    fs.writeFileSync(at("plugin", "go.mod"), "module plugin\n", "utf8");
    const link = (target: string): void =>
      fs.symlinkSync(
        at(target),
        path.dirname(linked),
        process.platform === "win32" ? "junction" : "dir",
      );
    link("shared");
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
    try {
      topology.refresh(false);
      topology.setExtraInputs([at("plugin")]);
      await topology.whenIdle();
      assert.deepEqual(changes, []);

      write(at("shared", "value.ts"), 3);
      assert.deepEqual(
        await reported(at("shared", "value.ts"), "change"),
        edited(linked),
        "an edit behind the link is heard",
      );

      // A watcher opened on the directory itself is dead once another directory
      // stands there, though a recorded one would still deliver by path.
      const replace = (directory: string, by: string): (() => void) => {
        const opened = active().filter(
          ({ location }) => location === directory,
        );
        fs.renameSync(directory, at(`${path.basename(by)}-gone`));
        fs.renameSync(by, directory);
        return () => {
          assert.ok(opened.every((watcher) => watcher.active === false));
          assert.equal(
            active().filter(({ location }) => location === directory).length,
            opened.length,
            `${directory} is watched anew`,
          );
        };
      };
      const featureRenewed = replace(path.dirname(feature), at("prepared"));
      assert.deepEqual(
        await reported(path.dirname(feature), "rename"),
        edited(feature),
        "a file moved into place with its directory is compared",
      );
      featureRenewed();
      write(feature, 3);
      assert.deepEqual(
        await reported(feature, "change"),
        edited(feature),
        "the directory that took the place is watched",
      );

      if (process.platform === "win32") fs.rmdirSync(path.dirname(linked));
      else fs.unlinkSync(path.dirname(linked));
      link("other");
      assert.deepEqual(
        await reported(path.dirname(linked), "rename"),
        edited(linked),
        "a retargeted link brings the file behind it",
      );
      assert.deepEqual(
        active().filter(({ location }) => location.startsWith(at("shared"))),
        [],
        "the old target is released",
      );
      write(at("other", "value.ts"), 4);
      assert.deepEqual(
        await reported(at("other", "value.ts"), "change"),
        edited(linked),
        "the new target is watched",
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
        "a replaced directory of the plugin source is watched",
      );

      const held = active();
      for (const location of [feature, linked, plugin].map(path.dirname))
        assert.deepEqual(await reported(location, "rename"), []);
      assert.deepEqual(active(), held, "nothing was replaced");
    } finally {
      topology.close();
      assert.deepEqual(active(), []);
    }
  };
