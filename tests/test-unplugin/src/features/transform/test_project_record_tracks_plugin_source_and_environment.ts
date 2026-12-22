import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { pluginSourceState } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceState";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyBuildEnvironments } from "../../internal/supplyBuildEnvironments";

/**
 * Verifies project-record refresh follows the plugin source and its build
 * environment while ignoring unchanged and pruned source writes.
 *
 * A tree state includes the environment that keys a plugin build. The case
 * supplies it, and an E2E scene owns the native reading.
 *
 * 1. Deliver a real source-tree record and require unchanged refresh to stay
 *    quiet, including writes under .git and node_modules.
 * 2. Add a Go file and edit main.go; require each to move the signal, with a
 *    re-delivered current baseline returning to quiet between them.
 * 3. Change the environment and require invalidation.
 * 4. Answer first with an older reading of it and require quiet, because a
 *    mismatch is read again before it refutes a state.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual pluginSourceState and projectRecordFile/write/read/refreshProjectRecordFiles over a copied fixture. Literal signals zero/one distinguish unchanged and pruned writes, addition, recovery, edit and a changed build environment.
 * @evidence contracts/testing.md#independent-expectations Authored source inclusion/pruning and the changed label define quiet versus invalidation independently of the reported digest. Expected signals are literal; pluginSourceState supplies only the delivered baseline.
 * @evidence contracts/testing.md#distinguishing-cases Initial delivery and unchanged refresh, each ignored directory, a new Go file, re-delivery recovery, an existing-file edit, an environment change and an older first reading are separate rows. A null state is rejected as a baseline.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a copied fixture and a supplied build environment. No process runs.
 */
export async function test_project_record_tracks_plugin_source_and_environment(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-source-record-unit-"),
  );
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/unplugin/test/fixtures/e2e/project_record_moves_when_a_plugin_source_does/inputs-1",
    ),
    root,
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const source = path.join(root, "plugin");
  const sourceBytes = fs.readFileSync(path.join(source, "main.go"));
  const tool = path.join(root, ".ttsc");
  const file = projectRecordFile(tool, tsconfig);
  const { host, readings } = supplyBuildEnvironments("environment");
  const filesystem = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    buildEnvironments: readings,
  };
  const deliver = (): void => {
    const digest = pluginSourceState(
      source,
      undefined,
      undefined,
      filesystem,
    );
    assert.ok(digest, "the source must be readable");
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(
        resolveCompilerEnvironment(),
      ),
      inputs: {
        [source]: {
          identity: source,
          missing: false,
          state: { codec: "tree", digest },
        },
      },
      membership: null,
      root,
      signal: 0,
      tsconfig,
    });
  };
  const refresh = (view = filesystem): void =>
    refreshProjectRecordFiles(tool, undefined, view);
  const signal = (): number | undefined =>
    readProjectRecordFile(file)?.signal;
  deliver();
  assert.equal(signal(), 0, "first delivered record");
  refresh();
  assert.equal(signal(), 0, "unchanged source and environment");
  for (const pruned of ["node_modules", ".git"]) {
    fs.mkdirSync(path.join(source, pruned), { recursive: true });
    fs.writeFileSync(path.join(source, pruned, "ignored.go"), sourceBytes);
    refresh();
    assert.equal(signal(), 0, `${pruned}: ignored source write`);
  }
  fs.writeFileSync(path.join(source, "extra.go"), sourceBytes);
  refresh();
  assert.equal(
    signal(),
    1,
    "new Go source invalidates the delivered baseline",
  );
  deliver();
  refresh();
  assert.equal(signal(), 0, "current delivered state recovers quiet");
  fs.appendFileSync(path.join(source, "main.go"), "// edited\n");
  refresh();
  assert.equal(signal(), 1, "existing Go source edit invalidates");
  deliver();
  assert.equal(signal(), 0);
  host.label = "another environment";
  refresh();
  assert.equal(signal(), 1, "another build environment invalidates");
  deliver();
  refresh({
    ...filesystem,
    buildEnvironments: {
      ...readings,
      read: (_directory, again) =>
        again === true ? "another environment" : "environment",
    },
  });
  assert.equal(signal(), 0, "an older reading alone refutes nothing");
}
