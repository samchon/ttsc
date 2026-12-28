import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { NativePluginArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/NativePluginArguments";
import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies each optional argument reaches a compiler only when it applies.
 *
 * An argument too many changes a build in silence: a pinned root moves its
 * outputs, and a second `--pretty` overrides the user's own.
 *
 * 1. Compose the compiler's threading, diagnostic and root arguments.
 * 2. Compose the verbosity and the project context of a plugin's commands.
 *
 * @evidence contracts/testing.md#behavioral-verification The production composers answer for a project that was really resolved.
 * @evidence contracts/testing.md#independent-expectations Each row names the arguments that must be there or must not.
 * @evidence contracts/testing.md#distinguishing-cases A set, a cleared and an absent option differ, and so do an emitting and a checking build, and a host with and without the capability.
 * @evidence contracts/testing.md#execution-ownership Composition alone; no compiler or plugin starts.
 */
export function test_compiler_commands_carry_only_the_options_asked_for(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{ "files": ["main.ts"] }',
      "main.ts": "export {};\n",
    }),
  );
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const ledger = new TestFailureLedger();

  // 1.
  for (const [options, expected] of [
    [{}, []],
    [{ singleThreaded: false }, []],
    [{ singleThreaded: true }, ["--singleThreaded"]],
    [
      { checkers: 3, singleThreaded: true },
      ["--singleThreaded", "--checkers", "3"],
    ],
  ] as const)
    ledger.row(`threading of ${JSON.stringify(options)}`, () =>
      assert.deepEqual(
        TsgoArguments.createTsgoThreadingArgs(options),
        expected,
      ),
    );
  for (const [options, expected] of [
    [{}, []],
    [{ structuredDiagnostics: true }, ["--pretty", "false"]],
    [{ passthrough: ["--pretty"], structuredDiagnostics: true }, []],
  ] as const)
    ledger.row(`diagnostics of ${JSON.stringify(options)}`, () =>
      assert.deepEqual(
        TsgoArguments.createTsgoDiagnosticArgs({
          ...options,
          passthrough: [
            ...("passthrough" in options ? options.passthrough : []),
          ],
        }),
        expected,
      ),
    );
  ledger.row("a pinned root needs an emit", () => {
    const pinned = (emit: boolean) =>
      TsgoArguments.createTsgoBuildArgs(
        execution,
        { emit, pinInferredRootDir: true },
        { listEmittedFiles: false },
      ).includes("--rootDir");
    assert.equal(pinned(true), true);
    assert.equal(pinned(false), false);
  });
  ledger.row("a layout needs a root", () => {
    const out = path.join(root, "out");
    assert.equal(
      TsgoArguments.snapshotEmitLayout(execution, {}, out),
      undefined,
    );
    assert.equal(
      TsgoArguments.snapshotEmitLayout(
        execution,
        { pinInferredRootDir: true },
        out,
      ),
      undefined,
      "a root is pinned only for an emit",
    );
    const layout = TsgoArguments.snapshotEmitLayout(
      execution,
      { emit: true, privateEmitRootDir: root },
      out,
    );
    assert.equal(layout, undefined, "a root is taken only when it is pinned");
    assert.deepEqual(
      TsgoArguments.snapshotEmitLayout(
        execution,
        { emit: true, pinInferredRootDir: true, privateEmitRootDir: root },
        out,
      ),
      { jsx: undefined, outDir: out, rootDir: root },
    );
  });

  // 2.
  const plugin = {
    binary: process.execPath,
    config: {},
    kind: "executable" as const,
    source: root,
    stage: "transform" as const,
  };
  for (const [quiet, expected] of [
    [undefined, []],
    [false, ["--verbose"]],
    [true, ["--quiet"]],
  ] as const)
    ledger.row(`a plugin's check with quiet ${quiet}`, () =>
      assert.deepEqual(
        NativePluginArguments.createNativeCheckArgs(
          execution,
          { quiet },
          plugin,
        ).filter((argument) => /^--(?:verbose|quiet)$/.test(argument)),
        expected,
      ),
    );
  for (const projectContextArgs of [true, false])
    ledger.row(`project inputs with context ${projectContextArgs}`, () => {
      const composed = NativePluginArguments.createNativeProjectInputsArgs(
        execution,
        { ...plugin, capabilities: { projectContextArgs } },
      );
      assert.deepEqual(composed.slice(0, 2), [
        "project-inputs",
        `--tsconfig=${path.join(root, "tsconfig.json")}`,
      ]);
      assert.equal(
        composed.some((argument) =>
          argument.startsWith("--project-context-json="),
        ),
        projectContextArgs,
      );
    });
  ledger.throwIfFailed("optional arguments");
}
