import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { createWorkspaceProjectChecks } from "../../../../../packages/ttsc/src/launcher/internal/createWorkspaceProjectChecks";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the workspace queue can check an external member through its alias
 * so the check sees the selecting workspace and cycles keep physical identity.
 *
 * 1. Place a linked config inside the workspace and its target outside.
 * 2. Report both spellings, with the workspace alias first.
 * 3. Require both queue variants to check the alias once.
 *
 * @evidence contracts/testing.md#behavioral-verification The synchronous and asynchronous production queues receive one actual directory link and its target.
 * @evidence contracts/testing.md#independent-expectations Both spellings refer to one authored config. The first report carries the workspace path and supplies the check's logical identity.
 * @evidence contracts/testing.md#distinguishing-cases The original report and a later recursive report each name both spellings. Either queue must preserve the first spelling without visiting the target again.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls the queue through recording checks. No compiler starts, and the link is removed before test directory cleanup.
 */
export async function test_workspace_project_checks_keep_linked_config_spelling(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-check-alias-"),
  );
  const target = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-check-target-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  const physical = path.join(target, "tsconfig.json");
  const link = path.join(root, "member");
  const logical = path.join(link, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  fs.writeFileSync(physical, "{}");
  fs.symlinkSync(
    target,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    const result = { diagnostics: [], status: 0, stderr: "", stdout: "" };
    const checked: string[] = [];
    const check = (
      config: string,
      enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
    ) => {
      checked.push(config);
      enqueue(config, [physical, logical]);
      return result;
    };
    const inputs = [logical, physical];
    createWorkspaceProjectChecks({}, check)(consumer, inputs);
    assert.deepEqual(checked, [logical]);
    checked.length = 0;
    await createWorkspaceProjectChecks.async(async (...args) => check(...args))(
      consumer,
      inputs,
    );
    assert.deepEqual(checked, [logical]);
  } finally {
    fs.unlinkSync(link);
  }
}
