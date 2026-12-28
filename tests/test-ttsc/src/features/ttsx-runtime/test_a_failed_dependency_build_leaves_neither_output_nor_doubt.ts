import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what is left and told after a dependency could not be published, and
 * that a folder without a script counts as no build.
 *
 * A failure of the cleanup must not hide why the publication failed. A folder
 * taken for a build by mistake would leave the program without its modules.
 *
 * 1. Fail beside a private file, a private folder and one that is gone: the
 *    artifact goes, its neighbour stays and the first failure arrives as it
 *    is.
 * 2. Fail beside a folder that was meant to be a file: it stays, and both failures
 *    arrive.
 * 3. Ask for a script in a missing folder, in one of maps and declarations, and in
 *    one that holds a script two folders deep.
 *
 * @evidence contracts/testing.md#behavioral-verification The production functions remove and read real entries.
 * @evidence contracts/testing.md#independent-expectations The test creates the first failure itself and compares it by identity. It writes every file, so it knows which folder holds a script.
 * @evidence contracts/testing.md#distinguishing-cases A cleanup that succeeds stands beside one that cannot, and a map and a declaration beside a script of the same name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned folders; no build or program starts.
 */
export function test_a_failed_dependency_build_leaves_neither_output_nor_doubt(): void {
  const root = TestProject.tmpdir("ttsx-failed-publication-");
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const failure = new Error("the publication failed");
  const fail = (location: string, recursive: boolean): unknown => {
    try {
      DependencyBuildGeneration.throwAfterFailedArtifactCleanup(
        failure,
        location,
        recursive,
      );
    } catch (error) {
      return error;
    }
  };

  // 1.
  TestProject.writeFiles(root, {
    "file.tmp": "",
    "folder/deep/output.js": "",
    "neighbour.js": "",
  });
  assert.equal(fail(at("file.tmp"), false), failure);
  assert.equal(fail(at("folder"), true), failure);
  assert.equal(fail(at("gone"), false), failure);
  assert.deepEqual(fs.readdirSync(root), ["neighbour.js"]);

  // 2.
  fs.mkdirSync(at("folder"));
  const both = fail(at("folder"), false);
  assert.ok(both instanceof AggregateError);
  assert.equal(both.errors.length, 2);
  assert.equal(both.errors[0], failure);
  assert.equal(both.cause, failure);
  assert.ok(both.message.endsWith(at("folder")));
  assert.equal(fs.existsSync(at("folder")), true);

  // 3.
  assert.equal(DependencyBuildGeneration.emittedAnything(at("gone")), false);
  TestProject.writeFiles(at("folder"), {
    "lib/index.d.ts": "",
    "lib/index.js.map": "",
  });
  assert.equal(DependencyBuildGeneration.emittedAnything(at("folder")), false);
  TestProject.writeFiles(at("folder"), { "lib/deep/index.mjs": "" });
  assert.equal(DependencyBuildGeneration.emittedAnything(at("folder")), true);
}
