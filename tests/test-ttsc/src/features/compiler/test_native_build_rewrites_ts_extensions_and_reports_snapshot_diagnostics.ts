import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { runtimeCompilerArgs } from "../../../../../packages/ttsc/src/launcher/internal/runtimeCompilerArgs";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies native emit builds forward `--rewriteRelativeImportExtensions` when
 * `allowImportingTsExtensions` is enabled, and snapshot compiler failures
 * surface their diagnostics instead of exiting silently (#2121).
 *
 * 1. Check `TsgoArguments.createNativeBuildTsgoArgs` with
 *    `allowImportingTsExtensions: true`: emit includes
 *    `--rewriteRelativeImportExtensions` ahead of user passthrough so explicit
 *    `--rewriteRelativeImportExtensions false` still wins, while `emit: false`
 *    omits it.
 * 2. Check `runtimeCompilerArgs` when `--allowImportingTsExtensions` is forwarded
 *    on the CLI without an explicit rewrite setting, and when
 *    `--rewriteRelativeImportExtensions false` is explicitly supplied.
 * 3. Run `BuildExecution.runPreparedEmitPhase` with `forceEmitProvenance: true`
 *    and a check-stage plugin active (taking the real snapshot compiler emit
 *    path) on a `noEmit: true` + `allowImportingTsExtensions: true` project
 *    importing `./dep.ts`: default runtime emit succeeds and writes rewritten
 *    JS, while forwarding `--rewriteRelativeImportExtensions false` fails with
 *    status 2 and reports `TS5096` in stderr.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises production TsgoArguments.createNativeBuildTsgoArgs, runtimeCompilerArgs and BuildExecution.runPreparedEmitPhase through the real native snapshot emit pipeline on an owned temporary TypeScript project.
 * @evidence contracts/testing.md#independent-expectations Authored argv order, exit statuses (0 and 2), emitted `./dep.js` specifier text and the compiler's `TS5096` diagnostic text are checked directly against the TypeScript option contract.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts emit vs no-emit, configured vs CLI-forwarded `allowImportingTsExtensions`, default automatic rewrite vs explicit `--rewriteRelativeImportExtensions false`, and passing snapshot emit vs failing snapshot diagnostics.
 * @evidence contracts/testing.md#execution-ownership Every temporary project and private emit directory is created under os.tmpdir() and removed in finally; node_modules links are unlinked before recursive removal. The compiler host comes from the run's shared plugin cache.
 */
export function test_native_build_rewrites_ts_extensions_and_reports_snapshot_diagnostics(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-2121-ts-ext-")),
  );
  const project = path.join(root, "project");
  const tsLink = path.join(project, "node_modules", "typescript");
  let linked = false;
  try {
    fs.mkdirSync(path.join(project, "src"), { recursive: true });
    fs.mkdirSync(path.dirname(tsLink), { recursive: true });
    fs.symlinkSync(
      fs.realpathSync.native(
        path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
      ),
      tsLink,
      process.platform === "win32" ? "junction" : "dir",
    );
    linked = true;

    fs.writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({ name: "fixture-2121", type: "module" }),
    );
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          allowImportingTsExtensions: true,
          strict: true,
          types: [],
        },
        include: ["src/**/*.ts"],
      }),
    );
    fs.writeFileSync(
      path.join(project, "src", "dep.ts"),
      "export const answer = 42;\n",
    );
    fs.writeFileSync(
      path.join(project, "src", "index.ts"),
      'import { answer } from "./dep.ts";\nexport const result = answer;\n',
    );

    const tsgoBinary = resolveTsgo({ cwd: project }).binary;

    // 1. Unit check on TsgoArguments.createNativeBuildTsgoArgs
    const emitContext = BuildExecution.resolveExecutionContext({
      cwd: project,
      plugins: false,
      binary: tsgoBinary,
      emit: true,
    });
    const emitPayload = TsgoArguments.createNativeBuildTsgoArgs(emitContext, {
      emit: true,
      passthrough: ["--rewriteRelativeImportExtensions", "false"],
    });
    assert.ok(emitPayload !== undefined, "expected native build tsgo payload");
    const emitArgs = JSON.parse(emitPayload) as string[];
    const autoIndex = emitArgs.indexOf("--rewriteRelativeImportExtensions");
    const falseIndex = emitArgs.lastIndexOf(
      "--rewriteRelativeImportExtensions",
    );
    assert.ok(
      autoIndex !== -1 && autoIndex < falseIndex,
      `expected automatic --rewriteRelativeImportExtensions before user override, got: ${JSON.stringify(emitArgs)}`,
    );
    assert.equal(emitArgs[falseIndex + 1], "false");

    const noEmitContext = BuildExecution.resolveExecutionContext({
      cwd: project,
      plugins: false,
      binary: tsgoBinary,
      emit: false,
    });
    const noEmitPayload = TsgoArguments.createNativeBuildTsgoArgs(
      noEmitContext,
      { emit: false },
    );
    assert.equal(noEmitPayload, undefined);

    // 2. Unit check on runtimeCompilerArgs for CLI-forwarded --allowImportingTsExtensions
    const cliOnlyProject = {
      ...emitContext.project,
      compilerOptions: {
        ...emitContext.project.compilerOptions,
        allowImportingTsExtensions: undefined,
      },
    };
    const cliForwarded = runtimeCompilerArgs(cliOnlyProject, [
      "--allowImportingTsExtensions",
    ]);
    assert.ok(
      cliForwarded.includes("--rewriteRelativeImportExtensions"),
      `expected runtimeCompilerArgs to add --rewriteRelativeImportExtensions for CLI --allowImportingTsExtensions, got: ${JSON.stringify(cliForwarded)}`,
    );
    const cliExplicitFalse = runtimeCompilerArgs(cliOnlyProject, [
      "--allowImportingTsExtensions",
      "--rewriteRelativeImportExtensions",
      "false",
    ]);
    assert.equal(
      cliExplicitFalse.filter(
        (token) => token === "--rewriteRelativeImportExtensions",
      ).length,
      1,
      `expected explicit --rewriteRelativeImportExtensions false to stay unshadowed, got: ${JSON.stringify(cliExplicitFalse)}`,
    );

    // 3. Real snapshot build (check plugin active + forceEmitProvenance: true)
    const checkPlugin = {
      binary: process.execPath,
      config: { transform: "@ttsc/lint" },
      kind: "executable",
      name: "@ttsc/lint",
      reportsTypeScriptDiagnostics: true,
      source: "@ttsc/lint",
      stage: "check",
    } as unknown as ITtscLoadedNativePlugin;
    const executionWithCheck = {
      ...emitContext,
      nativePlugins: [checkPlugin],
    };
    const passedCheck: TtscBuildResult = {
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
      typeScriptDiagnosticsReported: true,
    };

    const passOutDir = path.join(root, "out-pass");
    fs.mkdirSync(passOutDir, { recursive: true });
    const passed = BuildExecution.runPreparedEmitPhase(
      {
        cacheDir: TestProject.sharedPluginCache(),
        cwd: project,
        tsconfig: path.join(project, "tsconfig.json"),
        emit: true,
        outDir: passOutDir,
        isolateOutputsTo: passOutDir,
        pinInferredRootDir: true,
        forceEmitProvenance: true,
        quiet: true,
        passthrough: runtimeCompilerArgs(emitContext.project),
      },
      executionWithCheck,
      passedCheck,
      [],
      BuildTiming.createBuildTiming({}),
    );
    assert.equal(
      passed.status,
      0,
      `expected snapshot emit with check plugin and allowImportingTsExtensions to pass, got status=${passed.status}, stderr=${passed.stderr}, stdout=${passed.stdout}, diagnostics=${JSON.stringify(passed.diagnostics)}`,
    );
    const emittedIndex = passed.emittedFiles?.find((file) =>
      file.endsWith(`${path.sep}index.js`),
    );
    assert.ok(emittedIndex, "expected index.js to be emitted");
    assert.match(
      fs.readFileSync(emittedIndex, "utf8"),
      /["']\.\/dep\.js["']/,
      "expected relative .ts import extension to be rewritten to .js",
    );

    // 4. Real snapshot build failing with TS5096 must report its diagnostic text in stderr
    const failOutDir = path.join(root, "out-fail");
    fs.mkdirSync(failOutDir, { recursive: true });
    const failed = BuildExecution.runPreparedEmitPhase(
      {
        cacheDir: TestProject.sharedPluginCache(),
        cwd: project,
        tsconfig: path.join(project, "tsconfig.json"),
        emit: true,
        outDir: failOutDir,
        isolateOutputsTo: failOutDir,
        pinInferredRootDir: true,
        forceEmitProvenance: true,
        quiet: true,
        passthrough: [
          ...runtimeCompilerArgs(emitContext.project),
          "--rewriteRelativeImportExtensions",
          "false",
        ],
      },
      executionWithCheck,
      passedCheck,
      [],
      BuildTiming.createBuildTiming({}),
    );
    assert.equal(failed.status, 2, "expected TS5096 to fail with status 2");
    assert.match(
      failed.stderr,
      /TS5096/,
      `expected snapshot build failure to surface TS5096 in stderr, got stderr=${JSON.stringify(failed.stderr)} stdout=${JSON.stringify(failed.stdout)}`,
    );
    // Linking the compiler host dominates this case, so it uses the run's host
    // instead of one cached below its own project (#2226).
    assert.deepEqual(fs.readdirSync(path.dirname(tsLink)), ["typescript"]);
  } finally {
    if (linked) {
      if (process.platform === "win32") fs.rmdirSync(tsLink);
      else fs.unlinkSync(tsLink);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}
