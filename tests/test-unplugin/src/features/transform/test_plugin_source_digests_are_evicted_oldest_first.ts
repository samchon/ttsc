import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pluginSourceDigest } from "ttsc/plugin-source";

import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { pluginSourceFilesDigest } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceFilesDigest";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies the process keeps the digests of the 128 plugin directories it used
 * last.
 *
 * A long-lived host meets the plugins of many projects. Without a bound the
 * digests of closed projects stay, and with a wrong order the plugin in use is
 * read again at every delivery.
 *
 * 1. Digest 130 directories and use the second one again on the way.
 * 2. Edit the first two while their metadata is held.
 * 3. Assert the first is read from the disk and the second answers its old digest.
 *
 * @evidence contracts/testing.md#behavioral-verification pluginSourceFilesDigest runs over real directories, and only the metadata of two is held.
 * @evidence contracts/testing.md#independent-expectations ttsc's own pluginSourceDigest reads the edited bytes. Held metadata leaves the bound as the only reason for a new read.
 * @evidence contracts/testing.md#distinguishing-cases The first two directories are equal but for the one later use.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary directories. No plugin is built.
 */
export function test_plugin_source_digests_are_evicted_oldest_first(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-plugin-digests-"),
  );
  const digestRoot = path.join(root, "plugin-digests");
  const clockRef = path.join(root, "plugin-clock");
  fs.mkdirSync(clockRef, { recursive: true });
  const past = new Date(Date.now() - 3_600_000);
  const pluginDirs: string[] = [];
  for (let i = 0; i < 130; i += 1) {
    const dir = path.join(digestRoot, `p-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    const goMod = path.join(dir, "go.mod");
    fs.writeFileSync(goMod, `module example.com/p${i}\n\ngo 1.24\n`);
    fs.utimesSync(goMod, past, past);
    // Only the first two are edited; the others fill the map.
    if (i < 2) {
      const mainGo = path.join(dir, "main.go");
      fs.writeFileSync(mainGo, `package main\nconst id = ${i}\n`);
      fs.utimesSync(mainGo, past, past);
    }
    pluginDirs.push(dir);
  }
  nextFilesystemTick();
  const heldStats = new Map<string, fs.BigIntStats>();
  const digestFs: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat: (location) =>
      heldStats.get(path.resolve(location)) ??
      DEFAULT_FILESYSTEM_OPERATIONS.lstat(location),
  };
  refreshFilesystemClockReference(clockRef, digestFs);
  const oldDigest0 = pluginSourceFilesDigest(pluginDirs[0]!, digestFs);
  const oldDigest1 = pluginSourceFilesDigest(pluginDirs[1]!, digestFs);
  for (let i = 2; i < pluginDirs.length; i += 1) {
    pluginSourceFilesDigest(pluginDirs[i]!, digestFs);
    if (i === 70) {
      // Touch p-1 mid-way so it stays newer than p-0 under LRU eviction.
      pluginSourceFilesDigest(pluginDirs[1]!, digestFs);
    }
  }
  // Hold metadata of p-0 and p-1 and mutate both files on disk.
  for (const idx of [0, 1]) {
    const dir = pluginDirs[idx]!;
    heldStats.set(path.resolve(dir), DEFAULT_FILESYSTEM_OPERATIONS.lstat(dir));
    for (const name of ["go.mod", "main.go"]) {
      const file = path.join(dir, name);
      heldStats.set(
        path.resolve(file),
        DEFAULT_FILESYSTEM_OPERATIONS.lstat(file),
      );
    }
    fs.appendFileSync(path.join(dir, "main.go"), "// mutated\n");
  }
  const freshDigest0 = pluginSourceDigest(pluginDirs[0]!);
  assert.notEqual(freshDigest0, oldDigest0);
  assert.equal(
    pluginSourceFilesDigest(pluginDirs[0]!, digestFs),
    freshDigest0,
    "oldest untouched plugin directory must have been evicted beyond the 128-entry LRU cap and re-read from disk",
  );
  assert.equal(
    pluginSourceFilesDigest(pluginDirs[1]!, digestFs),
    oldDigest1,
    "recently touched plugin directory must survive 128-entry LRU eviction and reuse its cached digest under held metadata",
  );
}
