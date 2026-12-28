import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies the source factory returns the native check descriptor contract.
 *
 * An explicit empty JSON config keeps this call on the plain-data path. The
 * result's stage and capabilities tell the host which check and project-input
 * responsibilities the descriptor owns. The host asks for nothing that a
 * capability does not name: without `checkObservations` no check is reused, and
 * without `residentCheck` every edit of a watch starts a process. This source
 * call cannot establish the emitted package export or the host's actual
 * consumption of those fields.
 *
 * 1. Write an empty rules config in one disposable root.
 * 2. Call the actual default source factory with that explicit config.
 * 3. Require its callable export, name, stage and the whole list of capabilities.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual default createTtscPlugin export is callable and its JSON-only invocation returns name @ttsc/lint, stage check, reportsTypeScriptDiagnostics true and every capability of the native host. Wrong descriptor metadata, a missing capability and one that nobody announced fail their exact assertion.
 * @evidence contracts/testing.md#independent-expectations The supported lint descriptor contract independently requires a callable factory, the @ttsc/lint check stage, TypeScript diagnostic ownership and fifteen capabilities. These literal expectations are not generated from the returned descriptor or read from source text.
 * @evidence contracts/testing.md#distinguishing-cases This positive owns the metadata values on a contributor-free JSON path, and compares the capabilities as one whole, so each of them can fail it alone. Existing entry-validation and config units own rejected inputs; built module assembly and actual native check publication remain distinct E2E connections, not outcomes certified by this call.
 * @evidence contracts/testing.md#execution-ownership This matching source-unit entry uses the existing direct-source loadFactory helper to select the actual CommonJS default export, then calls it over an explicit private JSON fixture removed in finally. It evaluates no executable config, builds no native artifact, installs no consumer and starts no product host; it does not load lib/index.js.
 */
export function test_source_factory_returns_the_native_check_descriptor_contract(): void {
  const root = TestProject.tmpdir("ttsc-lint-source-descriptor-unit-");
  try {
    fs.writeFileSync(path.join(root, "lint.config.json"), '{"rules":{}}\n');
    const createTtscPlugin = TestLintPlugin.loadFactory();
    assert.equal(typeof createTtscPlugin, "function");
    const descriptor = createTtscPlugin({
      ...TestLintPlugin.factoryContext({
        transform: "@ttsc/lint",
        configFile: "./lint.config.json",
      }),
      cwd: root,
      pluginConfigDir: root,
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    });
    assert.equal(descriptor.name, "@ttsc/lint");
    assert.equal(descriptor.stage, "check");
    assert.equal(descriptor.reportsTypeScriptDiagnostics, true);
    assert.deepEqual(descriptor.capabilities, {
      checkIncrementalState: true,
      checkObservations: true,
      compilerArgsCwd: true,
      diagnosticsTiming: true,
      environmentInputs: true,
      graphNodes: true,
      lsp: true,
      projectContextArgs: true,
      projectDiagnostics: true,
      projectInputs: true,
      residentCheck: true,
      residentCheckCandidates: true,
      residentCheckProjects: true,
      threadingArgs: true,
      workspaceProjectChecks: true,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
