import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that losing coverage of execution inputs requires reselecting
 * plugins even before any change names the affected declaration (#3218).
 *
 * 1. Refuse the separate directories of a config, response and source file.
 * 2. Refuse recursive project coverage for each kind of declaration.
 * 3. Compare ordinary losses with those that could conceal a cold change.
 * 4. Exhaust registrations before a second response file or a project declaration
 *    and check the scope of the single report (#3325).
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology classifies failed subscriptions for both compiler and project declarations.
 * @evidence contracts/testing.md#independent-expectations Config, response and reload declarations affect execution selection. Ordinary inputs require a fresh program only.
 * @evidence contracts/testing.md#distinguishing-cases The same failed parent leaves either a response file or only source unwatched. Recursive roots, immediate entries and linked declarations each lose a later registration.
 * @evidence contracts/testing.md#execution-ownership The exported unit supplies compiler membership and recorded subscriptions. It opens no native watch or process.
 */
export async function test_watch_reload_coverage_follows_declarations(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("watch-loss-"));
  const source = path.join(root, "src");
  const flags = path.join(root, "flags");
  const main = path.join(source, "main.ts");
  const config = path.join(root, "tsconfig.json");
  const file = path.join(flags, "input.json");
  fs.mkdirSync(source);
  fs.mkdirSync(flags);
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(config, '{"files":["src/main.ts"]}');
  fs.writeFileSync(path.join(flags, "options.rsp"), "--strict");
  fs.writeFileSync(file, "{}");

  for (const kind of ["compiler", "file", "reload", "directory"]) {
    const errors = new Map<string, boolean>();
    const recorded = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        passthrough: ["@flags/options.rsp"],
        projectRoot: root,
        tsconfig: config,
      },
      {
        onError: (location, error, reload) => {
          assert.equal((error as Error).message, "refused");
          errors.set(location, reload === true);
        },
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
      },
      (location, recursive, listener) => {
        if (kind === "compiler" || recursive) throw new Error("refused");
        return recorded.openDirectoryWatch(location, recursive, listener);
      },
      recorded.openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      undefined,
      undefined,
      undefined,
      { platform: "linux", streams: () => false },
    );
    try {
      topology.refresh(false);
      if (kind !== "compiler")
        topology.setProjectInputs({
          root,
          files: kind === "file" ? [file] : [],
          globs: [],
          reloadFiles: kind === "reload" ? [file] : [],
          reloadDirectories: kind === "directory" ? [flags] : [],
        });
      await topology.whenIdle();
      assert.equal(
        errors.get(root),
        kind !== "file",
        "lost configuration coverage",
      );
      if (kind === "compiler") {
        assert.equal(errors.get(flags), true);
        assert.equal(errors.get(source), false);
      }
    } finally {
      topology.close();
    }
  }

  // The watch of a hears neither response file. The first is already
  // covered by a/deep. Only the second still needs a registration.
  const parent = path.join(root, "a");
  TestProject.writeFiles(root, { "a/deep/first.rsp": "--noEmit" });
  for (const second of [true, false]) {
    const errors: boolean[] = [];
    const recorded = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        passthrough: [
          "@a/deep/first.rsp",
          ...(second ? ["@flags/options.rsp"] : []),
        ],
        projectRoot: root,
        tsconfig: config,
      },
      {
        onError: (location, error, reload) => {
          assert.equal(location, parent);
          assert.equal((error as NodeJS.ErrnoException).code, "ENOSPC");
          errors.push(reload === true);
        },
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
      },
      (location, recursive, listener) => {
        if (location === parent && errors.length === 0)
          throw Object.assign(new Error("limit"), { code: "ENOSPC" });
        return recorded.openDirectoryWatch(location, recursive, listener);
      },
      recorded.openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      undefined,
      undefined,
      undefined,
      { platform: "linux", streams: () => false },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      assert.deepEqual(errors, [second], "skipped response coverage");
    } finally {
      topology.close();
    }
  }

  const member = path.join(source, "member");
  fs.mkdirSync(member);
  for (const lane of ["root", "entry", "link"]) {
    const link = lane === "link";
    // File symlinks can require a privilege on Windows.
    if (link && process.platform === "win32") continue;
    const ordinary = link ? path.join(source, "linked.ts") : main;
    const reload = path.join(flags, "linked.json");
    if (link) {
      fs.symlinkSync(main, ordinary);
      fs.symlinkSync(file, reload);
    }
    const project = link ? root : lane === "entry" ? member : source;
    const errors: boolean[] = [];
    const attempts: string[] = [];
    const recorded = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: project, files: [], projectRoot: project, tsconfig: config },
      {
        onError: (location, error, lost) => {
          assert.equal(location, source);
          assert.equal((error as NodeJS.ErrnoException).code, "EMFILE");
          errors.push(lost === true);
        },
        onInputChange: () => undefined,
        onTopologyChange: () => undefined,
      },
      (location, recursive, listener) => {
        if (recursive === (lane === "root")) {
          attempts.push(location);
          throw Object.assign(new Error("limit"), { code: "EMFILE" });
        }
        return recorded.openDirectoryWatch(location, recursive, listener);
      },
      recorded.openFileWatch,
    );
    try {
      if (link) {
        // Settle the recursive subscription before introducing the links.
        topology.setProjectInputs({ root: project, files: [main], globs: [] });
        await topology.whenIdle();
      }
      topology.setProjectInputs({
        root: project,
        files: [ordinary],
        globs: [],
        reloadFiles: link ? [reload] : lane === "entry" ? [config] : [],
        reloadDirectories: lane === "root" ? [flags] : [],
      });
      await topology.whenIdle();
      assert.deepEqual(errors, [true], `skipped ${lane} coverage`);
      assert.deepEqual(attempts, [source], `repeated ${lane} refusal`);
    } finally {
      topology.close();
    }
  }
}
