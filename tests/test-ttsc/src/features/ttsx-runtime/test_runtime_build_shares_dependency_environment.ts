import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that only the launcher additions disappear from a shared build key.
 *
 * 1. Compare a direct request with its child under the same compiler.
 * 2. Change the user's options, layout and check policy independently.
 * 3. Disable sharing and compare the original requests again.
 *
 * @evidence contracts/testing.md#behavioral-verification The proof factory computes the identities used for project lookup with real compiler selection.
 * @evidence contracts/testing.md#independent-expectations A launcher preload and a hint to the same compiler add no user input. A changed user option or map location must distinguish requests.
 * @evidence contracts/testing.md#distinguishing-cases Matching records, changed options, checked requests, layout depth and the default policy distinguish selective normalization from dropping the environment. The unit does not execute an emit.
 * @evidence contracts/testing.md#execution-ownership The named unit runs the resolver and proof factory over a temporary project linked to the existing installation without spawning a compiler.
 */
export function test_runtime_build_shares_dependency_environment(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"include":["src"]}',
      "src/main.ts": "export const x = 42;",
    }),
  );
  fs.symlinkSync(
    TestProject.physicalPath(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules"),
    ),
    path.join(root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const selected = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    env: { TTSC_TSGO_BINARY: undefined },
  });
  const direct = {
    NODE_OPTIONS: "--enable-source-maps",
    TTSX_NODE_OPTIONS_RECORD: undefined,
    TTSC_TSGO_BINARY: undefined,
    TTSX_EXPERIMENTAL_SHARED_EMIT: "1",
  };
  const child = {
    ...direct,
    ...TtsxNodeOptions.give(direct, "--require hooks --enable-source-maps"),
    TTSC_TSGO_BINARY: selected.tsgo.binary,
  };
  const key = (env: NodeJS.ProcessEnv, unchecked = true, dir = "emit") => {
    const identity = RuntimeBuildInputs.create(
      {
        emit: true,
        plugins: false,
        env,
        forceEmitProvenance: true,
        skipDiagnosticsCheck: unchecked,
        isolateOutputsTo: path.join(root, dir),
        runtimeCacheDir: path.join(root, "cache/runtime-builds"),
      },
      selected,
    )?.identity?.();
    assert.ok(identity);
    return identity;
  };
  assert.equal(key(direct), key(child));
  assert.notEqual(
    key(direct),
    key({ ...child, NODE_OPTIONS: "--trace-warnings" }),
  );
  assert.notEqual(key(direct), key(child, true, "nested/emit"));
  assert.notEqual(key(direct, false), key(child, false));
  assert.notEqual(
    key({ ...direct, TTSX_EXPERIMENTAL_SHARED_EMIT: undefined }),
    key({ ...child, TTSX_EXPERIMENTAL_SHARED_EMIT: undefined }),
  );
}
