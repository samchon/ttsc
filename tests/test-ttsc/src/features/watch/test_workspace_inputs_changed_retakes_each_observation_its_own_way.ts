import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { workspaceInputsChanged } from "../../../../../packages/ttsc/src/compiler/internal/build/workspaceInputsChanged";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the stale-input check re-takes a digest by reading and a kind by
 * stat, so a workspace input edited before its watcher registered is noticed.
 *
 * The watch publishes the paths a check consulted only after the check, so an
 * edit in between is visible only by comparing the current filesystem with what
 * the check recorded (samchon/ttsc#1994).
 *
 * 1. Record a manifest digest, a file, a directory and a missing path.
 * 2. Require no change while each still matches.
 * 3. Change each one alone and require a change.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production predicate against real files and compares its verdict after each authored transition.
 * @evidence contracts/testing.md#independent-expectations The digest comes from node:crypto over the authored bytes and the kinds from what the test created, not from the predicate.
 * @evidence contracts/testing.md#distinguishing-cases Same-size different bytes change a digest; a file replaced by a directory changes a kind; creating a missing path and finding a recorded unavailable path present each report a change, while unchanged entries do not.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export over a TestProject allocation; no watcher or host starts.
 */
export function test_workspace_inputs_changed_retakes_each_observation_its_own_way(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-inputs-"),
  );
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const config = path.join(root, "tsconfig.json");
  const packages = path.join(root, "packages");
  const modules = path.join(root, "node_modules", ".modules.yaml");
  fs.writeFileSync(manifest, 'packages: ["a/*"]\n');
  fs.writeFileSync(config, "{}");
  fs.mkdirSync(packages);
  const digest = (text: string) =>
    "sha256:" + crypto.createHash("sha256").update(text).digest("hex");
  const recorded = {
    [manifest]: digest('packages: ["a/*"]\n'),
    [config]: "file",
    [packages]: "directory",
    [modules]: "missing",
  };
  assert.equal(workspaceInputsChanged(recorded), false);
  assert.equal(workspaceInputsChanged({}), false);

  fs.writeFileSync(manifest, 'packages: ["b/*"]\n');
  assert.equal(
    workspaceInputsChanged({ [manifest]: recorded[manifest]! }),
    true,
    "same-size different bytes must change the digest",
  );
  assert.equal(
    workspaceInputsChanged({ [manifest]: digest('packages: ["b/*"]\n') }),
    false,
  );

  fs.rmSync(config);
  fs.mkdirSync(config);
  assert.equal(
    workspaceInputsChanged({ [config]: "file" }),
    true,
    "a file replaced by a directory must change its kind",
  );
  assert.equal(workspaceInputsChanged({ [config]: "directory" }), false);

  fs.mkdirSync(path.dirname(modules));
  fs.writeFileSync(modules, "layoutVersion: 5\n");
  assert.equal(
    workspaceInputsChanged({ [modules]: "missing" }),
    true,
    "a created path must no longer read as missing",
  );
  assert.equal(
    workspaceInputsChanged({ [packages]: "unavailable" }),
    true,
    "a path the host could not observe is now a directory",
  );
  assert.equal(
    workspaceInputsChanged({
      [packages]: "directory",
      [path.join(root, "absent")]: "missing",
    }),
    false,
  );
}
