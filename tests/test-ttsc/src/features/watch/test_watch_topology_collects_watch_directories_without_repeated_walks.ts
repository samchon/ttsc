import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a topology collects its watch directories without walking a shared
 * ancestor chain once per file, and selects the outermost Windows directories
 * without comparing every pair (samchon/ttsc#2013).
 *
 * Each source walked its directory chain up to the project root again, and the
 * Windows watch compared every pair of directories, so a large Program spent
 * quadratic time before it registered a watcher. Path keys and containment
 * checks are the unit of that work, so their counts expose a regression without
 * timing.
 *
 * 1. List 120 sources at the bottom of a 24-level chain and 150 declarations in
 *    disjoint library directories outside the project, and count path keys and
 *    containment checks during one refresh.
 * 2. Assert the key count reaches one key per file and stays below what one walk
 *    per deep source alone would cost. The containment count reaches one check
 *    per library and stays below one check per pair of directories.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes a real project; V8 counts how often it enters the owners of path keys and containment.
 * @evidence contracts/testing.md#independent-expectations The bounds follow from the fixture's shape: 120 deep sources times 24 levels for repeated walks, and the square of the directory count for pairwise selection. Each file needs a key, and each library directory one check against the project.
 * @evidence contracts/testing.md#distinguishing-cases A walk repeated per file exceeds the key bound and a pairwise Windows selection exceeds the containment bound, while the shared-walk and prefix selection stay under both. A counter that no longer sees the work falls below the lower bounds.
 * @evidence contracts/testing.md#execution-ownership A fresh worker owns its profiler, temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_collects_watch_directories_without_repeated_walks(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const workspace = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-linear-directories-"),
  );
  const root = path.join(workspace, "project");
  const depth = 24;
  const deep = path.join(
    root,
    "src",
    ...Array.from({ length: depth }, (_, index) => `d${index}`),
  );
  fs.mkdirSync(deep, { recursive: true });
  const files: string[] = [];
  for (let index = 0; index < 120; ++index) {
    const file = path.join(deep, `deep${index}.ts`);
    fs.writeFileSync(file, `export const deep${index} = ${index};\n`);
    files.push(file);
  }
  // Libraries outside the project, as workspace sources and packages are:
  // none holds another, so each is an outermost Windows directory.
  const libraries = 150;
  for (let index = 0; index < libraries; ++index) {
    const directory = path.join(workspace, "libraries", `library${index}`);
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, "index.d.ts");
    fs.writeFileSync(file, `export declare const library${index}: number;\n`);
    files.push(file);
  }
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
  );

  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [...files],
    undefined,
    undefined,
    undefined,
    undefined,
    // Only a recursive backend selects the outermost directories.
    { platform: "win32", streams: () => true },
  );
  const session = new Session();
  session.connect();
  let keys = 0;
  let containments = 0;
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    await session.post("Profiler.takePreciseCoverage");
    topology.refresh(false);
    await topology.whenIdle();
    const { result } = await session.post("Profiler.takePreciseCoverage");
    await session.post("Profiler.stopPreciseCoverage");
    const entered = (name: string, script: string): number =>
      result
        .filter(({ url }) => url.replaceAll("\\", "/").endsWith(script))
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === name)
        .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    keys = entered("pathKey", "/WatchPaths.ts");
    containments = entered(
      "isFilesystemPathIdentityWithin",
      "/isFilesystemPathIdentityWithin.ts",
    );
  } finally {
    session.disconnect();
    topology.close();
  }
  assert.ok(
    keys >= files.length,
    `${keys} path keys: each of the ${files.length} files needs one`,
  );
  assert.ok(
    keys < 120 * depth,
    `${keys} path keys: a walk repeated per deep source costs ${120 * depth}`,
  );
  const directories = depth + libraries + 2;
  assert.ok(
    containments >= libraries,
    `${containments} containment checks: each of the ${libraries} libraries needs one`,
  );
  assert.ok(
    containments < (directories * directories) / 2,
    `${containments} containment checks: pairwise selection of ${directories} directories costs ${(directories * directories) / 2}`,
  );
}
