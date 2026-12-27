import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { dependencyCacheKey } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheKey";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an unreadable root cannot select the build of an empty file.
 *
 * Both successful builds and failures live under the selected address. A
 * missing input once selected the empty digest and could reuse either (#3497).
 *
 * 1. Select an empty file twice, edit it and restore the empty file.
 * 2. Remove the file and put a directory at its path.
 * 3. Require a read failure for each unusable input.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual source capture and dependency key operate on an owned native file. An exception must precede address selection for missing and nonregular paths.
 * @evidence contracts/testing.md#independent-expectations Equality follows from authored bytes, without computing a reference hash or relying on timestamp resolution.
 * @evidence contracts/testing.md#distinguishing-cases Repeated empty content can reuse its address. A changed file differs. A missing file and a directory are independent failures.
 * @evidence contracts/testing.md#execution-ownership This unit reads and writes one temporary path. It starts no hook, child process or compiler.
 */
export function test_runtime_root_source_requires_readable_bytes(): void {
  const root = TestProject.tmpdir("ttsx-root-key-");
  const file = path.join(root, "script.ts");
  const select = () =>
    dependencyCacheKey(path.join(root, "tsconfig.json"), {
      root: DependencyBuildGeneration.captureRoot(file).identity,
    });
  fs.writeFileSync(file, "");
  const empty = select();
  assert.equal(select(), empty);
  fs.writeFileSync(file, "export {};");
  assert.notEqual(select(), empty);
  fs.writeFileSync(file, "");
  assert.equal(select(), empty);

  fs.unlinkSync(file);
  assert.throws(select, "missing root selected a cache address");
  fs.mkdirSync(file);
  assert.throws(select, "directory selected a cache address");
}
