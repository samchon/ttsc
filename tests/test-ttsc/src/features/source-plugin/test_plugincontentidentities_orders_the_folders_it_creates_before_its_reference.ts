import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the first store of a project leaves the project's folder older than
 * the clock reference it mints.
 *
 * The store creates `node_modules/.cache` in a project that has none, which is
 * an entry of the project's own folder. In the tick of the reference it reads
 * as an entry of the compile's time. With one more entry beside the project,
 * the folder then looked renamed, and the build of an unchanged program was
 * never recorded (samchon/ttsc#2897).
 *
 * 1. Open the first store of a project without a cache. It waits once, for the
 *    folders it created and before it minted anything.
 * 2. Compare the stamps of the project's folder with the reference of its device.
 * 3. Open a second store: it creates no folder and waits for none.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store is opened over real folders with its real wait, and the folder's own stamps are compared with the reference it hands out.
 * @evidence contracts/testing.md#independent-expectations The folder was last changed by the store itself, so its stamps are older than a reference that was minted afterwards.
 * @evidence contracts/testing.md#distinguishing-cases A fine clock orders the stamps without a wait, so the recorded wait tells the repaired store on every filesystem. The second store tells a wait for new folders from a wait for each store.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over folders of its own, below one temporary directory.
 */
export function test_plugincontentidentities_orders_the_folders_it_creates_before_its_reference(): void {
  const projectRoot = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-first-store-"),
  );
  TestProject.writeFiles(projectRoot, {
    "package.json": '{"private":true}',
    "tsconfig.json": "{}",
  });
  const waits: { root: string; settled: boolean; minted: string[] }[] = [];
  const open = (): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open(
      { projectRoot, env: {} },
      undefined,
      (root, directory, limit) => {
        const minted = fs.readdirSync(directory);
        const settled = PluginContentIdentities.settle(root, directory, limit);
        waits.push({ root, settled, minted });
        return settled;
      },
    );
    assert.ok(store !== undefined);
    return store;
  };

  const store = open();
  assert.ok(
    store.root.startsWith(path.join(projectRoot, "node_modules") + path.sep),
    store.root,
  );
  assert.deepEqual(waits, [{ root: store.root, settled: true, minted: [] }]);
  assert.equal(
    PluginContentIdentities.separable(
      store.references,
      fs.statSync(projectRoot, { bigint: true }),
      true,
    ),
    true,
  );

  open();
  assert.equal(
    waits.length,
    1,
    "a store that finds its folders waits for none",
  );
}
