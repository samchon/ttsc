import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that no record store opens inside a plugin source, because each
 * record would change the source it describes.
 *
 * 1. Open a store beside the source.
 * 2. Open one inside it. There is no store, and no folder is left.
 *
 * @evidence contracts/testing.md#behavioral-verification The production entry opens stores over real folders.
 * @evidence contracts/testing.md#independent-expectations The case places both folders and knows which one lies in the source.
 * @evidence contracts/testing.md#distinguishing-cases Both calls name the same source and differ in the place of the cache alone.
 * @evidence contracts/testing.md#execution-ownership One temporary folder; nothing starts.
 */
export function test_a_record_store_lies_in_no_source_it_describes(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ "plugin/main.go": "package main\n" }),
  );
  const source = path.join(root, "plugin");
  const open = (cacheDir: string) =>
    PluginContentIdentities.open({
      projectRoot: root,
      cacheDir,
      env: {},
      sources: [source],
    });

  // 1.
  assert.ok(open(path.join(root, "cache")));

  // 2.
  const inside = path.join(source, "cache");
  assert.equal(open(inside), undefined);
  assert.equal(fs.existsSync(inside), false);
}
