import assert from "node:assert/strict";
import path from "node:path";

import { WorkspaceCheckReports } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceCheckReports";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies both check lanes can combine several native workspace reports in
 * order and hand the watch the complete set of observed paths.
 *
 * 1. Add reports with overlapping projects and observations, including a failed
 *    host and a host with inputs but no delegated projects.
 * 2. Check delegation precedence, input publication and the original result.
 * 3. Compare an explicitly empty input report with an absent report.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the production collector and asserts the delegated fields and captured publication.
 * @evidence contracts/testing.md#independent-expectations Literal host reports and independently specified results establish the expected precedence and deduplication.
 * @evidence contracts/testing.md#distinguishing-cases Includes a duplicate config, conflicting observation, ineligible owner, failed report, explicit empty inputs and absent inputs.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner invokes the named export; it allocates no fixture or child process.
 */
export function test_workspace_check_reports_merge_native_observations(): void {
  const root = path.resolve("workspace");
  const owner = path.join(root, "tsconfig.json");
  const first = path.join(root, "first", "tsconfig.json");
  const second = path.join(root, "second", "tsconfig.json");
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const ok: TtscBuildResult = {
    diagnostics: [],
    status: 0,
    stderr: "",
    stdout: "",
  };
  const failed = { ...ok, status: 2, stderr: "check failed\n" };
  const observations = Object.freeze({ [manifest]: "file" });
  const published: Readonly<Record<string, string>>[] = [];
  const options = {
    onWorkspaceInputs(inputs: Readonly<Record<string, string>>): void {
      assert.equal(this, options);
      published.push(inputs);
    },
  };
  const reports = new WorkspaceCheckReports();
  reports.add({ ...ok, workspaceOwner: first, workspaceInputs: observations });
  reports.add({ ...ok, workspaceOwner: owner, workspaceConfigs: [first] });
  reports.add({
    ...failed,
    workspaceOwner: second,
    workspaceConfigs: [second, first],
    workspaceInputs: { [manifest]: "missing", [second]: "file" },
  });

  assert.deepEqual(reports.finish(failed, options), {
    ...failed,
    workspaceOwner: owner,
    workspaceConfigs: [first, second],
  });
  // The two hosts saw the manifest before and after an edit.
  assert.deepEqual(published, [{ [manifest]: "moved", [second]: "file" }]);
  assert.deepEqual(observations, { [manifest]: "file" });

  const empty = new WorkspaceCheckReports();
  empty.add({ ...ok, workspaceConfigs: [], workspaceInputs: {} });
  assert.equal(empty.finish(ok, options), ok);
  assert.equal(new WorkspaceCheckReports().finish(ok, options), ok);
  assert.equal(published.length, 2);
  assert.deepEqual(published[1], {});
}
