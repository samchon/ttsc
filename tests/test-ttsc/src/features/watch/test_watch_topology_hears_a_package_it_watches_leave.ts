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

/**
 * Verifies a package without declarations starts one build when it goes, though
 * only the watch of its own directory tells it.
 *
 * MacOS reports a removed directory by its own name and nothing it held. While
 * the topology watched the package itself, that name led to no file the import
 * had ended at, so two of five removals started no build (samchon/ttsc#2906).
 *
 * 1. Watch a project whose import finds no package, under the rules of both
 *    platforms that watch one directory at a time.
 * 2. Install the package, as a directory and as a link to one, and report a build
 *    that began before the install could be told from it: the topology keeps
 *    its own watch in the package.
 * 3. Remove the package's directory and tell only the watches opened on it, by its
 *    name: one build starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology, trace reader and places act on real directories; the compiler's answers and the watch events are authored, and the events arrive only through watchers it holds.
 * @evidence contracts/testing.md#independent-expectations The import ended at a file that is gone, so exactly one build is due.
 * @evidence contracts/testing.md#distinguishing-cases A directory of the package's own name and one behind a link of another name, whose loss the system tells by the target's name. On the unrepaired code both start no build.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned trees with recorded subscriptions; no compiler or native watcher starts.
 */
export async function test_watch_topology_hears_a_package_it_watches_leave(): Promise<void> {
  for (const platform of ["darwin", "linux"] as const)
    for (const linked of [false, true]) await leave(platform, linked);
}

/** Install a package, let the topology watch it, and remove its directory. */
async function leave(
  platform: "darwin" | "linux",
  linked: boolean,
): Promise<void> {
  const message = `${platform}, ${linked ? "linked" : "installed"}`;
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-leaving-package-"),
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
  // A member beside it, so that the directory of packages is heard.
  const present = write(path.join(packages, "present", "index.d.ts"));
  const program = [main, present];
  const place = path.join(packages, "plain");
  const script = path.join(place, "index.js");
  const trace = (): string[] => [
    `======== Resolving module 'plain' from '${main}'. ========`,
    "Searching all ancestor node_modules directories for preferred extensions: TypeScript, Declaration.",
    ...(fs.existsSync(script)
      ? [
          `File '${path.join(place, "index.d.ts")}' does not exist.`,
          `File '${script}' exists - use it as a name resolution result.`,
          `======== Module name 'plain' was successfully resolved to '${script}'. ========`,
        ]
      : ["======== Module name 'plain' was not resolved. ========"]),
  ];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const changes: WatchInputChange[] = [];
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => "same",
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => program,
    undefined,
    undefined,
    async () => program,
    async () => ({
      files: program,
      places: unresolvedImportPlaces(trace(), root, Date.now(), program),
    }),
    { platform, streams: () => true },
  );
  const told = async (): Promise<number> => {
    await topology.whenIdle();
    return changes.splice(0).length;
  };
  const report = (startedAt: number): Promise<number> => {
    topology.refresh(true, program, undefined, startedAt);
    topology.followUnresolvedImports(`plain ${fs.existsSync(script)}`);
    return told();
  };
  try {
    // 1.
    topology.refresh(false);
    assert.equal(await told(), 0, `${message}: the first listing`);
    assert.equal(
      await report(Date.now() + 5_000),
      0,
      `${message}: the first report`,
    );

    // 2.
    const began = Date.now();
    const target = linked ? path.join(base, "elsewhere", "other") : place;
    write(path.join(target, "index.js"));
    if (linked)
      fs.symlinkSync(
        target,
        place,
        process.platform === "win32" ? "junction" : "dir",
      );
    deliverWatchEvent(recorder.watchers, place, "rename");
    assert.equal(await told(), 1, `${message}: it arrived`);
    assert.equal(await report(began), 0, `${message}: its report`);
    const inside = recorder.watchers.filter(
      ({ active, location }) => active && location === target,
    );
    assert.equal(inside.length, 1, `${message}: one watch in the package`);

    // 3.
    fs.rmSync(target, { recursive: true });
    deliverWatchEvent(inside, target, "rename");
    assert.equal(await told(), 1, `${message}: it left`);
  } finally {
    topology.close();
  }
}
