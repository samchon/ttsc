import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { CompilerDiagnostics } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerDiagnostics";
import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what an emit asks of the compiler after a check has passed, and for
 * a project that imports `.ts` files.
 *
 * A build with a lint host once checked its Program twice, because the emit
 * repeated the check the host had reported in full. A runtime emit of a `.ts`
 * importing project once failed, and without a word (#2121).
 *
 * 1. Accept a passed check only with its acknowledgement and the declared
 *    capability.
 * 2. Compose the direct and native emit arguments. `--noCheck` and the import
 *    rewrite must precede the user's flags, so an explicit `false` wins, and be
 *    absent from a pass that emits nothing or only prints.
 * 3. Compose the runtime's arguments for a configured and a forwarded option.
 * 4. Render a failure that came back without text, and leave other text alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate, argument composers and renderer decide on plain inputs and one parsed project.
 * @evidence contracts/testing.md#independent-expectations The compiler lets the last spelling of an option win, which fixes the argument order. Diagnostic text follows the compiler's own line format.
 * @evidence contracts/testing.md#distinguishing-cases Each condition of a passed check is withheld once. Emit, no-emit, a terminal request, a skipped check and a user's override differ in their arguments. A result with text stays the same object.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary project. The Go unit `TestBuildPreservesEmitAndDiagnosticModes` proves what the compiler host does with the forwarded flags, and `test_snapshot_emit_never_mixes_two_generations` that they reach it.
 */
export function test_emit_arguments_follow_the_passed_check_and_ts_imports(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          allowImportingTsExtensions: true,
          module: "nodenext",
          noEmit: true,
          types: [],
        },
        files: ["main.ts"],
      }),
      "main.ts": "export const value = 1;\n",
      "plain.json": '{"files":["main.ts"]}',
    }),
  );
  const resolve = (tsconfig: string, emit = true) =>
    BuildExecution.resolveExecutionContext({
      binary: process.execPath,
      cwd: root,
      emit,
      plugins: false,
      tsconfig,
    });
  const plain = resolve("plain.json");
  const rewriting = resolve("tsconfig.json");

  // 1. Which check stands for the emit's own.
  const lint: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    config: { transform: "lint" },
    kind: "executable",
    reportsTypeScriptDiagnostics: true,
    source: "lint",
    stage: "check",
  };
  const complete = { status: 0, typeScriptDiagnosticsReported: true } as const;
  assert.equal(BuildExecution.checkCoversEmit(complete, [lint]), true);
  assert.equal(BuildExecution.checkCoversEmit({ status: 0 }, [lint]), false);
  assert.equal(
    BuildExecution.checkCoversEmit({ ...complete, status: 2 }, [lint]),
    false,
  );
  assert.equal(
    BuildExecution.checkCoversEmit(complete, [
      { ...lint, reportsTypeScriptDiagnostics: undefined },
    ]),
    false,
  );

  // 2. The emit arguments.
  type Options = Parameters<typeof TsgoArguments.createTsgoBuildArgs>[1];
  const direct = (options: Options) =>
    TsgoArguments.createTsgoBuildArgs(plain, options, {
      listEmittedFiles: false,
    });
  const native = (execution: typeof plain, options: Options): string[] =>
    JSON.parse(
      TsgoArguments.createNativeBuildTsgoArgs(execution, options) ?? "[]",
    ) as string[];
  const precedes = (args: readonly string[], flag: string) => {
    const user = args.lastIndexOf(flag);
    assert.ok(
      args.indexOf(flag) !== -1 && args.indexOf(flag) < user,
      `${flag} precedes the user's: ${JSON.stringify(args)}`,
    );
    assert.equal(args[user + 1], "false");
  };
  const checked = {
    emit: true,
    passthrough: ["--noCheck", "false"],
    programChecked: true,
  };
  precedes(direct(checked), "--noCheck");
  precedes(native(plain, checked), "--noCheck");
  assert.ok(
    direct({ emit: true, skipDiagnosticsCheck: true }).includes("--noCheck"),
  );
  assert.ok(!direct({ emit: true }).includes("--noCheck"));
  assert.ok(
    !direct({
      emit: true,
      passthrough: ["--showConfig"],
      programChecked: true,
    }).includes("--noCheck"),
    "a print-and-exit request shows the user's configuration",
  );
  assert.deepEqual(direct({ emit: false, programChecked: true }), [
    "-p",
    path.join(root, "plain.json"),
    "--noEmit",
  ]);
  assert.deepEqual(native(plain, { emit: true }), []);

  const rewrite = "--rewriteRelativeImportExtensions";
  precedes(
    native(rewriting, { emit: true, passthrough: [rewrite, "false"] }),
    rewrite,
  );
  assert.ok(
    !native(resolve("tsconfig.json", false), { emit: false }).includes(rewrite),
  );

  // 3. The runtime's own arguments.
  assert.ok(runtimeCompilerArgs(rewriting.project).includes(rewrite));
  const forwarded = ["--allowImportingTsExtensions"];
  assert.ok(runtimeCompilerArgs(plain.project, forwarded).includes(rewrite));
  assert.equal(
    runtimeCompilerArgs(plain.project, [...forwarded, rewrite, "false"]).filter(
      (argument) => argument === rewrite,
    ).length,
    1,
  );

  // 4. A failure that came back as structured entries only.
  const silent = {
    diagnostics: [
      {
        category: "error" as const,
        code: 5096,
        file: null,
        messageText: "Option can only be used when noEmit is set.",
      },
    ],
    status: 2,
    stderr: "",
    stdout: "",
  };
  assert.deepEqual(CompilerDiagnostics.renderSilentFailure(silent), {
    ...silent,
    stderr: "error TS5096: Option can only be used when noEmit is set.\n",
  });
  const ledger = new TestFailureLedger();
  for (const [name, spoken] of Object.entries({
    "error text": { ...silent, stderr: "reported" },
    "output text": { ...silent, stdout: "reported" },
    "no entry": { ...silent, diagnostics: [] },
  }))
    ledger.row(name, () =>
      assert.equal(CompilerDiagnostics.renderSilentFailure(spoken), spoken),
    );
  ledger.throwIfFailed("results that need no text");
}
