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
 * 1. Open the first store of twenty projects without a cache.
 * 2. Compare the stamps of each project's folder with the reference of its device.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store is opened over real folders, and their own stamps are compared with the reference it hands out.
 * @evidence contracts/testing.md#independent-expectations The folder was last changed by the store itself, so its stamps are older than a reference that was minted afterwards.
 * @evidence contracts/testing.md#distinguishing-cases A clock with steps of some milliseconds gives one of twenty openings both stamps in one step unless the store waits. A finer clock orders them by itself.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over folders of its own, below one temporary directory.
 */
export function test_plugincontentidentities_orders_the_folders_it_creates_before_its_reference(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-first-store-"));
  for (let index = 0; index < 20; ++index) {
    const projectRoot = path.join(root, `project-${index}`);
    TestProject.writeFiles(projectRoot, {
      "package.json": '{"private":true}',
      "tsconfig.json": "{}",
    });
    const store = PluginContentIdentities.open({ projectRoot, env: {} });
    assert.ok(store !== undefined);
    assert.ok(
      store.root.startsWith(path.join(projectRoot, "node_modules") + path.sep),
      store.root,
    );
    assert.equal(
      PluginContentIdentities.separable(
        store.references,
        fs.statSync(projectRoot, { bigint: true }),
        true,
      ),
      true,
      `project ${index}`,
    );
  }
}
