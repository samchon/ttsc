import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an emit after a passed complete check runs the compiler with
 * `--noCheck`, so a build with a lint host checks its Program once.
 *
 * A check host such as `@ttsc/lint` acknowledges a complete TypeScript report
 * for the Program, and the build then emitted through a compiler that checked
 * every file again: a one-shot build checked twice, and every emitting watch
 * cycle checked its affected files twice.
 *
 * 1. Run the emit phase over a project with a type error, after a check host's
 *    passed report that acknowledged completeness, and after one that did not:
 *    assert the first emits without checking and the second reports the error.
 * 2. Compose emit arguments after a passed check, for a caller that skips the
 *    diagnostics check, after an explicit `--noCheck false`, for
 *    `--showConfig`, without emitting, and for a native host: assert
 *    `--noCheck` precedes the user's flags in each emit, and is absent
 *    otherwise.
 * 3. Repeat the emit with `forceEmitProvenance` and the native check plugin, which
 *    is the runtime snapshot lane: an acknowledged report emits the same
 *    JavaScript without the type error, an unacknowledged report and an
 *    explicit `--noCheck false` still report it, and a syntax error still
 *    fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The production emit phase runs the installed TypeScript-Go compiler over a real project; whether its type error is reported shows whether the compiler checked.
 * @evidence contracts/testing.md#independent-expectations The fixture's type error, TS2322, is fixed by the source; the acknowledgement decides whether a complete check already stood for the Program, so the expected outcome follows from the check host's contract.
 * @evidence contracts/testing.md#distinguishing-cases An acknowledged versus an unacknowledged passed report separates an emit without a check from one with it, on the ordinary lane and the runtime snapshot lane; a passed check, a skipped diagnostics check, a user override, a terminal request, a no-emit pass and the native host payload separate where the flag appears. A syntax error is still the emit's own failure.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and runs the installed compiler synchronously; a local check executable rejects the dependency before emit. The remaining cases supply a passed check directly. The snapshot lane takes its compiler host from the run's shared plugin cache.
 */
export function test_emit_after_a_passed_check_skips_the_compilers_second_check(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "commonjs",
          outDir: "dist",
          rootDir: "src",
          strict: true,
          target: "es2022",
        },
        include: ["src"],
      }),
      "src/main.ts": 'export const value: number = "text";\n',
    }),
  );
  try {
    const context = BuildExecution.resolveExecutionContext({
      binary: resolveTsgo({ cwd: process.cwd() }).binary,
      cwd: root,
      emit: true,
      plugins: false,
    });
    const lint = {
      binary: process.execPath,
      config: { transform: "lint" },
      kind: "executable",
      name: "lint",
      reportsTypeScriptDiagnostics: true,
      source: "lint",
      stage: "check",
    } as unknown as ITtscLoadedNativePlugin;
    const execution = { ...context, nativePlugins: [lint] };
    // A dependency's noCheck emit still has to pass its own check plugins.
    const binary = path.join(root, "reject.cjs");
    fs.writeFileSync(
      binary,
      'console.error("dependency rejected"); process.exitCode = 1;',
    );
    const dependency = {
      cwd: root,
      emit: true,
      quiet: true,
      skipDiagnosticsCheck: true,
      forceEmitProvenance: true,
    };
    const rejected = BuildExecution.runPreparedBuild(
      dependency,
      BuildTiming.createBuildTiming({}),
      { ...context, nativePlugins: [{ ...lint, binary }] },
      dependency,
    );
    assert.match(rejected.stderr + rejected.stdout, /dependency rejected/);
    assert.equal(rejected.checkFailed, true);
    assert.ok(!fs.existsSync(path.join(root, "dist", "main.js")));

    const passed = (acknowledged: boolean): TtscBuildResult => ({
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
      ...(acknowledged ? { typeScriptDiagnosticsReported: true as const } : {}),
    });
    const emit = (acknowledged: boolean) => {
      fs.rmSync(path.join(root, "dist"), { force: true, recursive: true });
      return BuildExecution.runPreparedEmitPhase(
        { cwd: root, emit: true, quiet: true },
        execution,
        passed(acknowledged),
        [],
        BuildTiming.createBuildTiming({}),
      );
    };

    // 1. The acknowledged report stands for the emit's own check.
    const unchecked = emit(true);
    assert.equal(
      unchecked.status,
      0,
      `an acknowledged report's emit checks nothing: ${unchecked.stdout}${unchecked.stderr}`,
    );
    assert.doesNotMatch(`${unchecked.stdout}${unchecked.stderr}`, /TS2322/);
    const ordinaryJs = fs.readFileSync(path.join(root, "dist", "main.js"));
    const checked = emit(false);
    assert.match(
      `${checked.stdout}${checked.stderr}`,
      /TS2322/,
      "an unacknowledged report's emit checks the Program",
    );

    // 2. Where the flag appears.
    const configPath = path.join(root, "tsconfig.json");
    const args = (
      options: Parameters<typeof TsgoArguments.createTsgoBuildArgs>[1],
    ) =>
      TsgoArguments.createTsgoBuildArgs(context, options, {
        listEmittedFiles: false,
      });
    const user = ["--noCheck", "false"];
    const afterCheck = args({
      emit: true,
      passthrough: user,
      programChecked: true,
    });
    assert.ok(afterCheck.includes("--noCheck"));
    assert.ok(
      afterCheck.indexOf("--noCheck") < afterCheck.lastIndexOf("--noCheck"),
      `the user's explicit flag follows and wins: ${JSON.stringify(afterCheck)}`,
    );
    assert.ok(
      args({ emit: true, skipDiagnosticsCheck: true }).includes("--noCheck"),
    );
    assert.ok(
      !args({
        emit: true,
        passthrough: ["--showConfig"],
        programChecked: true,
      }).includes("--noCheck"),
      "a print-and-exit request shows the user's configuration",
    );
    assert.ok(!args({ emit: true }).includes("--noCheck"));
    assert.deepEqual(args({ emit: false, programChecked: true }), [
      "-p",
      configPath,
      "--noEmit",
    ]);
    const native = TsgoArguments.createNativeBuildTsgoArgs(context, {
      emit: true,
      passthrough: user,
      programChecked: true,
    });
    const nativeArgs = JSON.parse(native!) as string[];
    assert.ok(
      nativeArgs.indexOf("--noCheck") < nativeArgs.lastIndexOf("--noCheck"),
      `a native host receives the flag ahead of the user's: ${native}`,
    );
    assert.equal(
      TsgoArguments.createNativeBuildTsgoArgs(context, { emit: true }),
      undefined,
    );

    // 3. The runtime snapshot lane takes the same passed check. It runs only
    // with the project's installed compiler, which the resolved package is.
    const installed = {
      ...execution,
      tsgo: resolveTsgo({ cwd: process.cwd() }),
    };
    assert.notEqual(
      installed.tsgo.packageJson,
      "",
      "the snapshot lane is reached",
    );
    const snapshotJs = path.join(root, "dist", "main.js");
    const snapshotEmit = (acknowledged: boolean, passthrough?: string[]) => {
      fs.rmSync(path.join(root, "dist"), { force: true, recursive: true });
      return BuildExecution.runPreparedEmitPhase(
        {
          cacheDir: TestProject.sharedPluginCache(),
          cwd: root,
          emit: true,
          forceEmitProvenance: true,
          passthrough,
          quiet: true,
        },
        installed,
        passed(acknowledged),
        [],
        BuildTiming.createBuildTiming({}),
      );
    };
    const snapshot = snapshotEmit(true);
    assert.equal(
      snapshot.status,
      0,
      `a snapshot emit after an acknowledged report checks nothing: ${snapshot.stdout}${snapshot.stderr}`,
    );
    assert.doesNotMatch(`${snapshot.stdout}${snapshot.stderr}`, /TS2322/);
    assert.deepEqual(fs.readFileSync(snapshotJs), ordinaryJs);
    const snapshotChecked = snapshotEmit(false);
    assert.match(
      `${snapshotChecked.stdout}${snapshotChecked.stderr}`,
      /TS2322/,
      "a snapshot emit without an acknowledged report checks the Program",
    );
    const snapshotUser = snapshotEmit(true, ["--noCheck", "false"]);
    assert.match(
      `${snapshotUser.stdout}${snapshotUser.stderr}`,
      /TS2322/,
      "an explicit --noCheck false still checks the snapshot emit",
    );
    fs.writeFileSync(
      path.join(root, "src", "main.ts"),
      "export const broken = ;\n",
    );
    const syntax = snapshotEmit(true);
    assert.notEqual(
      syntax.status,
      0,
      "a syntax error still fails a snapshot emit that skipped the semantic check",
    );
    // Linking the compiler host dominates this case, so it uses the run's host
    // instead of one cached below its own project (#2226).
    assert.equal(
      fs.existsSync(path.join(root, "node_modules")),
      false,
      "the snapshot lane links no private compiler host",
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
