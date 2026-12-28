import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { NativePluginArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/NativePluginArguments";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the host of a transform pass receives the arguments of its
 * command and of its own capabilities, because a strict host ends at a flag that
 * it does not know.
 *
 * 1. Compose a build and a check under each emit, verbosity, threading and output
 *    option. Only a build takes the modifiers.
 * 2. Declare, deny and omit the project context for the selected host, beside a
 *    linked plugin that declares it.
 * 3. Ask for everything at once and require the order.
 * 4. Require the options, the plugins and the execution unchanged.
 *
 * @evidence contracts/testing.md#behavioral-verification The production composer writes the command of a transform host.
 * @evidence contracts/testing.md#independent-expectations Whole argument lists and the text of the plugin list are written by hand; the context names the paths of the temporary project.
 * @evidence contracts/testing.md#distinguishing-cases A quiet, a loud and an unstated verbosity stand under a build and a check. The linked plugin in front would give another answer if its capabilities were read.
 * @evidence contracts/testing.md#execution-ownership One temporary project without loaded plugins; no host starts.
 */
export function test_a_transform_host_gets_only_the_arguments_of_its_command(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ "tsconfig.json": '{"files":[]}' }),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const linked: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    capabilities: { projectContextArgs: true, emitProvenance: true },
    config: { transform: "@unit/linked", enabled: true },
    kind: "linked",
    name: "linked-before",
    source: root,
    stage: "transform",
  };
  const host: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    capabilities: {},
    config: { transform: "@unit/host", configFile: "native.config.json" },
    kind: "executable",
    name: "owner",
    source: root,
    stage: "transform",
  };
  const plugins = [linked, host];
  const core = [
    `--tsconfig=${tsconfig}`,
    '--plugins-json=[{"config":{"transform":"@unit/linked","enabled":true},"name":"linked-before","stage":"transform"},{"config":{"transform":"@unit/host","configFile":"native.config.json"},"name":"owner","stage":"transform"}]',
    `--cwd=${root}`,
  ];
  const context = `--project-context-json=${JSON.stringify({
    invocationCwd: root,
    logicalConfigPath: tsconfig,
    logicalProjectRoot: root,
    physicalConfigPath: fs.realpathSync.native(tsconfig),
    physicalProjectRoot: fs.realpathSync.native(root),
  })}`;
  const output = path.join(root, "private output");
  const ledger = new TestFailureLedger();

  // 1. The command and its modifiers.
  const rows: readonly [string, RunBuildOptions, string[]][] = [
    ["a plain build", {}, ["build", ...core]],
    ["an emit", { emit: true }, ["build", ...core, "--emit"]],
    [
      "a quiet emit to a folder",
      { emit: true, quiet: true, outDir: "private output" },
      ["build", ...core, "--emit", `--outDir=${output}`, "--quiet"],
    ],
    ["a loud build", { quiet: false }, ["build", ...core, "--verbose"]],
    [
      "a quiet check with threads",
      { emit: false, quiet: true, singleThreaded: true, checkers: 2 },
      ["check", ...core],
    ],
    [
      "a loud check with threads",
      { emit: false, quiet: false, singleThreaded: true, checkers: 2 },
      ["check", ...core],
    ],
    [
      "a loud check to a folder",
      { emit: false, quiet: false, outDir: "private output" },
      ["check", ...core, `--outDir=${output}`],
    ],
    [
      "a build with threads",
      { singleThreaded: true, checkers: 2 },
      ["build", ...core],
    ],
  ];
  const before = structuredClone({ plugins, rows });
  const executionBefore = JSON.stringify(execution);
  for (const [name, options, expected] of rows)
    ledger.row(name, () =>
      assert.deepEqual(
        NativePluginArguments.createNativeBuildArgs(
          execution,
          options,
          plugins,
        ),
        expected,
      ),
    );

  // 2. The context follows the host that runs, never the plugin before it.
  for (const [name, capabilities, expected] of [
    ["a declared context", { projectContextArgs: true }, [context]],
    ["a denied context", { projectContextArgs: false }, []],
    ["no capabilities", undefined, []],
  ] as const)
    ledger.row(name, () =>
      assert.deepEqual(
        NativePluginArguments.createNativeBuildArgs(execution, {}, [
          linked,
          { ...host, capabilities },
        ]),
        ["build", ...core, ...expected],
      ),
    );

  // 3. The order of all.
  ledger.row("a provenance, a context and an emit", () => {
    const provenance = path.join(root, "proof.json");
    assert.deepEqual(
      NativePluginArguments.createNativeBuildArgs(
        execution,
        { emit: true },
        [
          linked,
          {
            ...host,
            capabilities: { emitProvenance: true, projectContextArgs: true },
          },
        ],
        provenance,
      ),
      [
        "build",
        ...core,
        `--emit-provenance-json=${provenance}`,
        context,
        "--emit",
      ],
    );
  });

  // 4. Nothing that was given has changed.
  ledger.row("the given objects", () => {
    assert.deepEqual({ plugins, rows }, before);
    assert.equal(JSON.stringify(execution), executionBefore);
  });
  ledger.throwIfFailed("A transform host was given wrong arguments");
}
