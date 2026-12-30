import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type createLint from "../../../../../packages/lint/src/createTtscPlugin";
import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { NativePluginArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/NativePluginArguments";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildOptions } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildOptions";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies optional native threading arguments require declared host support.
 *
 * A formatter's changed text proves command execution, but not that the host
 * received the threading option. The actual argv composer must retain both
 * knobs for a capable host and omit them for an unsupported host regardless of
 * a built-in-looking label.
 *
 * 1. Resolve an actual config without loading plugins or invoking a compiler.
 * 2. Compose check/fix/format argv under true, false and absent capabilities.
 * 3. Check full core payload, optional knobs, command precedence and immutability.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual createNativeCheckArgs with an owned execution context and the capabilities that the lint factory declares.
 * @evidence contracts/testing.md#independent-expectations The native protocol gates threading by capability and gives format precedence over fix. The whole argument list, with its plugin JSON and context, is authored.
 * @evidence contracts/testing.md#distinguishing-cases A renamed capable host keeps both knobs and a host with a built-in label but no capability gets none. Each knob is given alone, together, false and not at all.
 * @evidence contracts/testing.md#execution-ownership One source unit over one temporary project; no plugin is loaded and no host starts. test_a_transform_host_gets_only_the_arguments_of_its_command owns the commands of a transform host.
 */
export function test_native_check_arguments_gate_threading_without_name_shortcuts(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {},
        include: ["src"],
      }),
      "src/main.ts": "export const value = 1;\n",
      "lint.config.json": JSON.stringify({ rules: {} }),
    }),
  );
  const selected = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  assert.equal(selected.pluginSetupFailure, undefined);
  const descriptorPath = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "lint",
    "src",
    "createTtscPlugin.ts",
  );
  const factory = (
    createRequire(import.meta.url)(descriptorPath) as {
      default: typeof createLint;
    }
  ).default;
  const descriptor = factory({
    binary: "",
    cwd: root,
    dirname: path.dirname(descriptorPath),
    filename: descriptorPath,
    plugin: { transform: "@ttsc/lint" },
    projectRoot: root,
    tsconfig: path.join(root, "tsconfig.json"),
  });
  assert.equal(descriptor.capabilities?.threadingArgs, true);
  const plugin: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    source: root,
    kind: "executable",
    name: "owner",
    stage: "check",
    config: { transform: "@unit/host", configFile: "native.config.json" },
    capabilities: descriptor.capabilities,
  };
  const execution = { ...selected, nativePlugins: [plugin] };
  const options = { format: true, singleThreaded: true, checkers: 2 };
  const before = structuredClone({ plugin, options });
  const baseline = NativePluginArguments.createNativeCheckArgs(
    execution,
    options,
    plugin,
  );
  const expectedBaseline = [
    "format",
    "--tsconfig=" + path.join(root, "tsconfig.json"),
    '--plugins-json=[{"config":{"transform":"@unit/host","configFile":"native.config.json"},"name":"owner","stage":"check"}]',
    "--cwd=" + root,
    "--project-context-json=" +
      JSON.stringify({
        invocationCwd: root,
        logicalConfigPath: path.join(root, "tsconfig.json"),
        logicalProjectRoot: root,
        physicalConfigPath: fs.realpathSync.native(
          path.join(root, "tsconfig.json"),
        ),
        physicalProjectRoot: fs.realpathSync.native(root),
      }),
    "--singleThreaded",
    "--checkers=2",
  ];
  const rows: readonly [
    string,
    TtscBuildOptions,
    ITtscLoadedNativePlugin,
    string,
    string[],
  ][] = [
    [
      "supported-both",
      options,
      plugin,
      "format",
      ["--singleThreaded", "--checkers=2"],
    ],
    [
      "renamed-supported",
      options,
      { ...plugin, name: "unrelated-third-party" },
      "format",
      ["--singleThreaded", "--checkers=2"],
    ],
    [
      "built-in-label-unsupported",
      options,
      { ...plugin, name: "@ttsc/lint", capabilities: { threadingArgs: false } },
      "format",
      [],
    ],
    [
      "absent-capability",
      options,
      { ...plugin, capabilities: {} },
      "format",
      [],
    ],
    [
      "absent-record",
      options,
      { ...plugin, capabilities: undefined },
      "format",
      [],
    ],
    [
      "single-only",
      { singleThreaded: true },
      plugin,
      "check",
      ["--singleThreaded"],
    ],
    ["checkers-only", { checkers: 2 }, plugin, "check", ["--checkers=2"]],
    ["explicit-false", { singleThreaded: false }, plugin, "check", []],
    ["no-options", {}, plugin, "check", []],
    [
      "fix",
      { fix: true, singleThreaded: true },
      plugin,
      "fix",
      ["--singleThreaded"],
    ],
    [
      "format-before-fix",
      { fix: true, format: true, checkers: 2 },
      plugin,
      "format",
      ["--checkers=2"],
    ],
  ];
  const actual = rows.map(([id, input, host]) => {
    const args = NativePluginArguments.createNativeCheckArgs(
      { ...selected, nativePlugins: [host] },
      input,
      host,
    );
    return {
      id,
      command: args[0],
      threading: args.filter(
        (arg) => arg === "--singleThreaded" || arg.startsWith("--checkers="),
      ),
    };
  });
  assert.deepEqual(
    actual,
    rows.map(([id, , , command, threading]) => ({ id, command, threading })),
  );
  assert.deepEqual(baseline, expectedBaseline);
  assert.deepEqual({ plugin, options }, before);
}
