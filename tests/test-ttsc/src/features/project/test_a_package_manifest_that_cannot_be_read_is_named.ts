import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a plugin load names the package manifest it cannot parse,
 * because its reader rarely wrote the file.
 *
 * 1. Load beside a whole manifest.
 * 2. Cut the manifest short and load again. The error begins with its path.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader searches the manifest of a real project and reads it.
 * @evidence contracts/testing.md#independent-expectations The path is the one the case wrote the text to.
 * @evidence contracts/testing.md#distinguishing-cases The project and its config stay the same, so only the cut text ends the load.
 * @evidence contracts/testing.md#execution-ownership One temporary project without plugins; nothing starts.
 */
export function test_a_package_manifest_that_cannot_be_read_is_named(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{ "name": "whole" }',
      "tsconfig.json": '{"files":[]}',
    }),
  );
  const manifest = path.join(root, "package.json");
  const load = () =>
    loadProjectPlugins({
      binary: "",
      tsconfig: path.join(root, "tsconfig.json"),
    });

  // 1.
  assert.deepEqual(load().nativePlugins, []);

  // 2.
  fs.writeFileSync(manifest, '{ "name": "broken", \n');
  assert.throws(
    load,
    (error: unknown) =>
      error instanceof Error &&
      error.message.startsWith(`ttsc: failed to parse ${manifest}`),
  );
}
