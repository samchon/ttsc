import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the check fallback respects the same file ownership as emit (#3281).
 *
 * 1. Store valid check state and link a neighbor at the next build-info path.
 * 2. Refuse a parked emit there, then try the standalone check fallback.
 * 3. Verify both names still hold the original bytes. Release the target
 *    and admit the same check state once.
 *
 * @evidence contracts/testing.md#behavioral-verification The real state store, parked copy and check fallback operate on a native hard link and a vacant name.
 * @evidence contracts/testing.md#independent-expectations The fixture writes distinct check and neighbor bytes. Both names must keep the latter until explicitly separated.
 * @evidence contracts/testing.md#distinguishing-cases A second writer must fail even after a successful seed and the neighbor must survive every attempt.
 * @evidence contracts/testing.md#execution-ownership TestProject owns both names and the isolated store. No compiler or process starts.
 */
export function test_runtime_check_seed_preserves_existing_build_info(): void {
  const root = TestProject.tmpdir("check-seed-");
  const sourceDir = path.join(root, "previous");
  const targetDir = path.join(root, "current");
  const name = RuntimeIncrementalState.BUILD_INFO_FILENAME;
  const sourceBuildInfoFile = path.join(sourceDir, name);
  const target = path.join(targetDir, name);
  const neighbor = path.join(root, "neighbor");
  const state = JSON.stringify({ version: "7.1.2" });
  fs.mkdirSync(sourceDir);
  fs.mkdirSync(targetDir);
  fs.writeFileSync(sourceBuildInfoFile, state);
  fs.writeFileSync(neighbor, "keep");
  fs.linkSync(neighbor, target);
  const store = {
    directory: path.join(root, "store"),
    key: "entry",
    identity: "same",
  };
  RuntimeIncrementalState.persistCheckBuildInfo({
    ...store,
    sourceDir,
    sourceBuildInfoFile,
  });
  const seed = () =>
    RuntimeIncrementalState.seedCheckOnlyBuildInfo({ ...store, targetDir });
  assert.equal(
    RuntimeIncrementalState.seedEmitDir({
      targetEmitDir: targetDir,
      sourceEmitDir: sourceDir,
      relocatedEmittedSources: {},
      fromDirectory: sourceDir,
    }),
    undefined,
  );
  assert.equal(
    seed(),
    false,
    "check seed overwrote an occupied build-info path",
  );
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
  assert.equal(fs.readFileSync(neighbor, "utf8"), "keep");
  fs.unlinkSync(target);
  assert.equal(seed(), true);
  assert.equal(seed(), false);
  assert.equal(fs.readFileSync(target, "utf8"), state);
  assert.equal(fs.readFileSync(neighbor, "utf8"), "keep");
}
