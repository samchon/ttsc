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

/**
 * Verifies that a compiler listing belongs to its original request (#3492).
 *
 * 1. Report the same root while a nested response file changes in place.
 * 2. Mask an inherited name, remove the mask and restore the arguments.
 * 3. Change a response or the config before a background answer arrives.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology consumes root reports and recorded renames. The fixture supplies the native listings and observes a gained member through its watcher.
 * @evidence contracts/testing.md#independent-expectations Only the library needs a listing after a root report. A JavaScript file joins under allowJs. A previous request cannot answer a changed one, even with an error.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged reports reuse the listing. An edit behind an unchanged token, a mask with no string value and a changed config must invalidate the old answer.
 * @evidence contracts/testing.md#execution-ownership The test uses temporary projects, recorded subscriptions and in-process listing operations. No compiler or native watcher starts.
 */
export async function test_watch_topology_qualifies_listings_by_the_compiler_request(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-listing-"));
  TestProject.writeFiles(root, {
    "app/tsconfig.json":
      '{"files":["main.ts"],"references":[{"path":"../lib"}]}',
    "app/main.ts": "export {};",
    "app/flags.txt": "@nested.txt",
    "app/nested.txt": "--allowJs false",
    "lib/tsconfig.json": '{"compilerOptions":{"composite":true}}',
    "lib/library.ts": "export {};",
    "lib/extra.js": "export {};",
  });
  const cwd = path.join(root, "app");
  const main = path.join(cwd, "main.ts");
  const nested = path.join(cwd, "nested.txt");
  const library = path.join(root, "lib", "library.ts");
  const extra = path.join(root, "lib", "extra.js");
  const env: NodeJS.ProcessEnv = {};
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  const listed: string[] = [];
  const topology = new WatchTopology(
    {
      cwd,
      emit: false,
      env,
      files: [],
      passthrough: ["@flags.txt"],
      tsconfig: path.join(cwd, "tsconfig.json"),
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
    fs.readdirSync,
    (project, options) => {
      assert.deepEqual(options.passthrough, ["@flags.txt"]);
      assert.equal(options.compilerArgsCwd, cwd);
      listed.push(path.basename(path.dirname(project.path)));
      return fs.readFileSync(nested, "utf8") === "--allowJs true"
        ? [library, extra]
        : [library];
    },
  );
  const report = async () => {
    listed.length = 0;
    topology.refresh(false, [main]);
    await topology.whenIdle();
    return listed.slice();
  };
  try {
    await report();
    assert.deepEqual(await report(), []);
    fs.writeFileSync(nested, "--allowJs true");
    assert.deepEqual(await report(), ["lib"], "reused a stale library listing");
    assert.deepEqual(await report(), []);
    env.TTSC_TSGO_BINARY = undefined;
    assert.deepEqual(await report(), ["lib"]);
    delete env.TTSC_TSGO_BINARY;
    assert.deepEqual(await report(), ["lib"]);
    fs.writeFileSync(nested, "--allowJs false");
    assert.deepEqual(await report(), ["lib"]);
    fs.writeFileSync(nested, "--allowJs true");
    await report();
    changes.length = 0;
    fs.appendFileSync(extra, "\nexport const added = 1;");
    deliverWatchEvent(recorder.watchers, extra, "change");
    await topology.whenIdle();
    assert.ok(
      changes.some((change) => "path" in change && change.path === extra),
    );
  } finally {
    topology.close();
  }
  for (const change of ["config", "response"])
    for (const fail of [true, false]) await delayedListing(change, fail);
}

/** Change selection after the worker reads its membership but before delivery. */
async function delayedListing(change: string, fail: boolean): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-delayed-"));
  const tsconfig = path.join(root, "tsconfig.json");
  const flags = path.join(root, "flags.txt");
  const main = path.join(root, "main.ts");
  const added = path.join(root, "added.ts");
  fs.writeFileSync(tsconfig, '{"include":["*.ts"]}');
  fs.writeFileSync(flags, "--allowJs false");
  fs.writeFileSync(main, "export {};");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const errors: unknown[] = [];
  let background = 0;
  let fresh = 0;
  const topology = new WatchTopology(
    { cwd: root, files: [], passthrough: ["@flags.txt"], tsconfig },
    {
      onError: (_location, error) => errors.push(error),
      onInputChange: () => undefined,
      onMembershipCandidates: async () => "unknown",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      fresh++;
      return [main, added];
    },
    undefined,
    undefined,
    async () => {
      background++;
      if (change === "config")
        fs.writeFileSync(tsconfig, '{"files":["main.ts","added.ts"]}');
      else fs.writeFileSync(flags, "--allowJs true");
      if (fail) throw new Error("obsolete listing");
      return [main];
    },
    async () => ({ files: [], places: [] }),
  );
  try {
    topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
    await topology.whenIdle();
    assert.equal(fresh, 0);
    fs.writeFileSync(added, "export {};");
    deliverWatchEvent(recorder.watchers, added, "rename");
    await topology.whenIdle();
    assert.deepEqual(errors, [], change);
    assert.equal(background, 1, change);
    assert.equal(fresh, 1, change);
  } finally {
    topology.close();
  }
}
