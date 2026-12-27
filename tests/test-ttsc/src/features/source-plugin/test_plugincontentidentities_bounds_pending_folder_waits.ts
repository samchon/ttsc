import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a host can forget old folder waits without trusting new stamps
 * (#3311).
 *
 * 1. Create 65 plain stores and revisit the oldest with an ordered open.
 * 2. Check a newer stamp and the exact boundary after a direct ordered open.
 * 3. Recreate a folder, overflow again and consume its hint through a link.
 *
 * @evidence contracts/testing.md#behavioral-verification Open real identity stores and count the requests to settle. Observe a file newer than the evicted root's fresh reference.
 * @evidence contracts/testing.md#independent-expectations The 64 pending roots exclude the first of 65. A direct ordered creation needs no pending slot. Recreating a directory moves it behind the others.
 * @evidence contracts/testing.md#distinguishing-cases The adjacent retained root, a repeated open and the next eviction distinguish capacity, consumption and renewal. The folder ordering unit covers the actual wait.
 * @evidence contracts/testing.md#execution-ownership This unit owns the roots and junction under one temporary directory. It injects the settle callback without changing the process clock.
 */
export function test_plugincontentidentities_bounds_pending_folder_waits(): void {
  const projectRoot = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-folder-waits-"),
  );
  const root = (index: number): string => path.join(projectRoot, String(index));
  const waits: string[] = [];
  const open = (
    cacheDir: string,
    ordered = false,
  ): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open(
      { projectRoot, cacheDir, ordered, env: {} },
      undefined,
      (directory) => {
        waits.push(fs.realpathSync.native(directory));
        return false;
      },
    );
    assert.ok(store);
    return store;
  };

  for (let i = 0; i < 65; ++i) open(root(i));
  assert.deepEqual(waits, []);
  const evicted = open(root(0), true);
  assert.deepEqual(waits, [], "ordered store waited for an evicted root");

  const file = path.join(projectRoot, "input");
  fs.writeFileSync(file, "new");
  const { dev } = fs.statSync(file, { bigint: true });
  const reference = evicted.references.get(dev);
  assert.ok(reference !== undefined);
  const later = new Date(Number(reference / 1_000_000n) + 60_000);
  fs.utimesSync(file, later, later);
  const observation = PluginContentIdentities.fileObservation(
    evicted.references,
    file,
  );
  assert.equal(observation?.separable, false);
  open(root(65), true);
  open(root(1), true);
  assert.deepEqual(waits, [root(65), root(1)]);

  // Refill the pending set, then refresh its oldest member. The next
  // creation should displace root 3 instead of the recreated root 2.
  open(root(66));
  const directory = SourceBuildCacheLayout.IDENTITY_CACHE_DIRNAME;
  fs.rmdirSync(path.join(root(2), directory));
  open(root(2));
  open(root(67));
  open(root(3), true);
  assert.deepEqual(waits, [root(65), root(1)]);
  const alias = path.join(projectRoot, "alias");
  fs.symlinkSync(root(2), alias, "junction");
  open(alias, true);
  open(root(2), true);
  open(root(67), true);
  open(root(67), true);
  assert.deepEqual(waits, [root(65), root(1), root(2), root(67)]);
}
