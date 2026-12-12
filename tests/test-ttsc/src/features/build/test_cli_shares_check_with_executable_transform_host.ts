import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the shared CLI check planner separates command and linked
 * manifests for an executable transform host and gates workspace delegation on
 * the host's own capabilities.
 *
 * 1. Plan an executable transform host alone and beside a linked transform with a
 *    linked check.
 * 2. Assert `--plugins-json` carries the transform entries while
 *    `TTSC_LINKED_PLUGINS_JSON` carries only the linked registrations in native
 *    init order.
 * 3. Require both `workspaceProjectChecks` and `checkObservations` on the
 *    executable host when workspace delegation is requested.
 * 4. Confirm a legacy executable host without a linked check stays separate.
 *
 * @evidence contracts/testing.md#behavioral-verification BuildExecution.planSharedNativeCheck produces the real argv, linked manifest and environment payloads from loaded descriptors.
 * @evidence contracts/testing.md#independent-expectations Authored transform and check entries define the command manifest, linked registration indices and capability gates.
 * @evidence contracts/testing.md#distinguishing-cases Executable alone, executable plus linked transform, missing checkObservations, missing workspaceProjectChecks and an unlinked legacy host each produce distinct planner outcomes.
 * @evidence contracts/testing.md#execution-ownership This unit owns a temporary project without compiling Go plugins or launching child processes.
 */
export function test_cli_shares_check_with_executable_transform_host(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["index.ts"]}',
      "index.ts": "export const value = 1;\n",
    }),
  );
  const context = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  const check: ITtscLoadedNativePlugin = {
    name: "@ttsc/lint",
    stage: "check",
    kind: "executable",
    binary: process.execPath,
    source: path.join(root, "lint"),
    config: { transform: "@ttsc/lint" },
    capabilities: {
      checkObservations: true,
      workspaceProjectChecks: true,
      threadingArgs: true,
      diagnosticsTiming: true,
    },
    linkedCheck: true,
  };
  const executable: ITtscLoadedNativePlugin = {
    name: "exec-transform",
    stage: "transform",
    kind: "executable",
    binary: path.join(root, "exec-host"),
    source: path.join(root, "exec"),
    config: { transform: "exec-transform" },
    capabilities: {
      preservesCheckSources: true,
      checkObservations: true,
      workspaceProjectChecks: true,
      residentCheck: true,
    },
  };
  const linked: ITtscLoadedNativePlugin = {
    name: "linked-transform",
    stage: "transform",
    kind: "linked",
    binary: executable.binary,
    source: path.join(root, "linked"),
    config: { transform: "linked-transform" },
    capabilities: { preservesCheckSources: true },
  };
  const noopWorkspaceChecks = () => ({
    diagnostics: [],
    status: 0,
    stdout: "",
    stderr: "",
  });

  // Executable transform host alone: --plugins-json keeps [executable], while
  // TTSC_LINKED_PLUGINS_JSON carries only [check] at registration index 0.
  const soloPlan = BuildExecution.planSharedNativeCheck(
    { emit: false, checkWorkspaceProjects: noopWorkspaceChecks },
    { ...context, nativePlugins: [check, executable] },
  );
  assert.ok(soloPlan);
  assert.equal(soloPlan.host, executable);
  assert.equal(soloPlan.workspaceProjects, true);
  assert.deepEqual(JSON.parse(soloPlan.manifest), [
    { name: "exec-transform", stage: "transform", config: executable.config },
  ]);
  assert.deepEqual(JSON.parse(soloPlan.linked), [
    { name: "@ttsc/lint", stage: "check", config: check.config },
  ]);

  // Executable host + linked transform: TTSC_LINKED_PLUGINS_JSON puts linked
  // transform at index 0 and linked check at index 1, matching Go init order.
  const mixedPlan = BuildExecution.planSharedNativeCheck(
    { emit: false, checkWorkspaceProjects: noopWorkspaceChecks },
    { ...context, nativePlugins: [check, executable, linked] },
  );
  assert.ok(mixedPlan);
  assert.equal(mixedPlan.host, executable);
  assert.deepEqual(JSON.parse(mixedPlan.manifest), [
    { name: "exec-transform", stage: "transform", config: executable.config },
    { name: "linked-transform", stage: "transform", config: linked.config },
  ]);
  assert.deepEqual(JSON.parse(mixedPlan.linked), [
    { name: "linked-transform", stage: "transform", config: linked.config },
    { name: "@ttsc/lint", stage: "check", config: check.config },
  ]);

  // Capability gating: workspace delegation requires both capabilities on the
  // executable host; without workspace delegation it still qualifies.
  for (const capabilities of [
    { preservesCheckSources: true as const, checkObservations: true as const },
    {
      preservesCheckSources: true as const,
      workspaceProjectChecks: true as const,
    },
  ]) {
    const partialHost: ITtscLoadedNativePlugin = {
      ...executable,
      capabilities,
    };
    assert.equal(
      BuildExecution.planSharedNativeCheck(
        { emit: false, checkWorkspaceProjects: noopWorkspaceChecks },
        { ...context, nativePlugins: [check, partialHost] },
      ),
      undefined,
    );
    assert.ok(
      BuildExecution.planSharedNativeCheck(
        { emit: false },
        { ...context, nativePlugins: [check, partialHost] },
      ),
    );
  }

  // Legacy executable host without linkedCheck stays on its separate path.
  const { linkedCheck: _omitted, ...standaloneCheck } = check;
  assert.equal(
    BuildExecution.planSharedNativeCheck(
      { emit: false },
      { ...context, nativePlugins: [standaloneCheck, executable] },
    ),
    undefined,
  );
}
