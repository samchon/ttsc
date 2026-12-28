import assert from "node:assert/strict";
import path from "node:path";

import { parseWorkspaceCheckConfigs } from "../../../../../packages/ttsc/src/compiler/internal/parseWorkspaceCheckConfigs";

/**
 * Verifies a check host's workspace report admits only absolute consulted
 * inputs with a host observation spelling.
 *
 * A watch observes every path workspace ownership consulted, so an input the
 * launcher cannot place or an observation it cannot re-take would leave a
 * delegation unwatched (samchon/ttsc#1994).
 *
 * 1. Decode inputs beside delegated configs, and inputs without configs.
 * 2. Reject configs and an owner that are no absolute paths.
 * 3. Reject a relative key, an unknown observation and a non-record field.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production decoder shared by the one-shot observation reader and the resident reply reader, and compares its returned record.
 * @evidence contracts/testing.md#independent-expectations Literal sha256, kind and absence spellings from the Go recorder and absolute paths built from the test's own root fix every expected record.
 * @evidence contracts/testing.md#distinguishing-cases Inputs with configs, inputs alone, no inputs, a relative key, an unknown spelling, a non-string observation, an array and null each take a different branch.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export; the decoder touches no filesystem, so no fixture is allocated.
 */
export function test_workspace_check_reports_validate_consulted_ownership_inputs(): void {
  const root = path.resolve("/workspace");
  const owner = path.join(root, "tsconfig.json");
  const sibling = path.join(root, "packages", "source", "tsconfig.json");
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const modules = path.join(root, "node_modules", ".modules.yaml");
  const directory = path.join(root, "packages", "source");
  const digest = "sha256:" + "0123456789abcdef".repeat(4);
  const inputs = {
    [manifest]: digest,
    [modules]: "missing",
    [directory]: "directory",
    [path.dirname(directory)]: "entries:" + "0".repeat(64),
    [sibling]: "file",
    [path.join(root, "socket")]: "other",
    [path.join(root, "denied")]: "unavailable",
  };

  assert.deepEqual(parseWorkspaceCheckConfigs([sibling], owner, inputs), {
    workspaceConfigs: [sibling],
    workspaceInputs: inputs,
    workspaceOwner: owner,
  });
  assert.deepEqual(
    parseWorkspaceCheckConfigs(undefined, undefined, { [manifest]: digest }),
    { workspaceInputs: { [manifest]: digest } },
    "a project that delegates nothing still reports what ownership consulted",
  );
  assert.deepEqual(parseWorkspaceCheckConfigs(undefined, undefined), {});

  for (const configs of [["packages/source/tsconfig.json"], [1], sibling])
    assert.throws(
      () => parseWorkspaceCheckConfigs(configs, owner),
      /absolute workspace project config paths/,
    );
  for (const invalid of ["tsconfig.json", null])
    assert.throws(
      () => parseWorkspaceCheckConfigs([sibling], invalid),
      /absolute workspace owner config path/,
    );

  for (const [label, invalid] of [
    ["relative key", { "pnpm-workspace.yaml": digest }],
    ["short digest", { [manifest]: "sha256:0123" }],
    ["short listing digest", { [directory]: "entries:0123" }],
    ["uppercase digest", { [manifest]: digest.toUpperCase() }],
    ["unknown kind", { [manifest]: "symlink" }],
    ["non-string observation", { [manifest]: 1 }],
    ["array", [manifest]],
    ["null", null],
  ] as const)
    assert.throws(
      () => parseWorkspaceCheckConfigs([sibling], owner, invalid),
      /workspace input observation/,
      label,
    );
}
