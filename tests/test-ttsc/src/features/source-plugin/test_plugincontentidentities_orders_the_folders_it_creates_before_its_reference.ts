import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the store that orders folders leaves the project's folder older than
 * its clock reference, and that no other store waits for that order.
 *
 * The first store creates `node_modules/.cache` in a project that has none,
 * which is an entry of the project's own folder. In the tick of the reference
 * it reads as an entry of the compile's time. With one more entry beside the
 * project, the folder then looked renamed, and the build of an unchanged
 * program was never recorded (samchon/ttsc#2897). Only a recorded `ttsx` build
 * reads that order, so a plain `ttsc` launch must not wait for it.
 *
 * 1. Open the first store of a project without a cache, as a plain launch does.
 *    It creates the folders and waits for none.
 * 2. Open an ordered store. It waits once, for the folders of the first store
 *    and before it minted anything of its own.
 * 3. Compare the stamps of the project's folder with the reference of its device.
 * 4. Open both kinds again: they find their folders and wait for none.
 * 5. In a second project, let the ordered store create the folders itself. It
 *    waits once as well.
 * 6. In a third project, `node_modules` is a link. The ordered store names the
 *    root through the link, and still waits for the folders of the plain one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store is opened over real folders with its real wait, and the folder's own stamps are compared with the reference it hands out.
 * @evidence contracts/testing.md#independent-expectations The folder was last changed by the store itself, so its stamps are older than a reference that was minted afterwards. The waits of each kind of store are literals.
 * @evidence contracts/testing.md#distinguishing-cases A fine clock orders the stamps without a wait, so the recorded waits tell the stores apart on every filesystem. The plain store before the ordered one tells a wait of the creator from a wait of the store that needs it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over folders of its own, below four temporary directories.
 */
export function test_plugincontentidentities_orders_the_folders_it_creates_before_its_reference(): void {
  const waits: { root: string; settled: boolean; minted: string[] }[] = [];
  const create = (): string => {
    const projectRoot = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-first-store-"),
    );
    TestProject.writeFiles(projectRoot, {
      "package.json": '{"private":true}',
      "tsconfig.json": "{}",
    });
    return projectRoot;
  };
  const open = (
    projectRoot: string,
    ordered?: boolean,
    cacheDir?: string,
  ): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open(
      { projectRoot, cacheDir, env: {}, ordered },
      undefined,
      (root, directory, limit) => {
        const minted = fs.readdirSync(directory);
        const settled = PluginContentIdentities.settle(root, directory, limit);
        waits.push({ root, settled, minted });
        return settled;
      },
    );
    assert.ok(store !== undefined);
    assert.equal(
      fs.realpathSync.native(store.root),
      fs.realpathSync.native(
        path.join(projectRoot, "node_modules", ".cache", "ttsc"),
      ),
    );
    return store;
  };
  const precedes = (
    projectRoot: string,
    store: PluginContentIdentities.Store,
  ): boolean =>
    PluginContentIdentities.separable(
      store.references,
      fs.statSync(projectRoot, { bigint: true }),
      true,
    );

  const plain = create();
  open(plain);
  assert.deepEqual(waits, [], "a plain store waits for no folder");

  const ordered = open(plain, true);
  assert.deepEqual(waits, [{ root: ordered.root, settled: true, minted: [] }]);
  assert.equal(precedes(plain, ordered), true);

  open(plain, true);
  open(plain);
  assert.equal(
    waits.length,
    1,
    "a store that finds its folders waits for none",
  );

  const direct = create();
  const own = open(direct, true);
  assert.deepEqual(waits.slice(1), [
    { root: own.root, settled: true, minted: [] },
  ]);
  assert.equal(precedes(direct, own), true);

  const linked = create();
  const installation = path.join(create(), "node_modules");
  fs.mkdirSync(installation);
  fs.symlinkSync(installation, path.join(linked, "node_modules"), "junction");
  open(linked);
  assert.equal(waits.length, 2);
  open(linked, true, path.join(linked, "node_modules", ".cache", "ttsc"));
  assert.equal(waits.length, 3, "one root, whatever its spelling");
}
