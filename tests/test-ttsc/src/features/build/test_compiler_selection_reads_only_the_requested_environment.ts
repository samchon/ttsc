import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { startResidentTransform } from "../../../../../packages/ttsc/src/compiler/internal/startResidentTransform";
import { transformProjectInMemory } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInMemory";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a launch uses the compiler that reported its options (#3494).
 *
 * 1. Change an override as the compiler answers a response-file query.
 * 2. Observe the compiler before emit, then prepare a second launch.
 * 3. Select a compiler and reject missing executables in single-file builds.
 * 4. Observe the helper path and its environment at both plugin loaders.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher names its compiler through onRuntimeDirectory. A supplied getter counts reads and the command owner records the actual reporting binary.
 * @evidence contracts/testing.md#independent-expectations The old value selects the first compiler. The changed value selects the next. Selection by itself needs no unrelated value. Each loader's helper must match the variable it receives.
 * @evidence contracts/testing.md#distinguishing-cases The second preparation uses an explicit project. An empty upper layer inherits, an undefined entry masks and Windows aliases select the first spelling.
 * @evidence contracts/testing.md#execution-ownership A temporary project provides both executables. The in-process owner answers the option report and a deliberate stop before emit exercises the launcher's cleanup.
 */
export function test_compiler_selection_reads_only_the_requested_environment(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-selection-"));
  TestProject.writeFiles(root, {
    first: "",
    second: "",
    "tsconfig.json": '{"files":["main.ts"]}',
    "main.ts": "export {};",
    "flags.rsp": "--strict true",
  });
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const selected: string[] = [];
  let binary = first;
  let reads = 0;
  const env = {
    TTSX_NODE_OPTIONS_RECORD: undefined,
    get TTSC_TSGO_BINARY() {
      return binary;
    },
    get TTSC_TEST_UNRELATED() {
      reads++;
      return "value";
    },
  };
  const stop = new Error("stop before emit");
  for (const project of [undefined, "tsconfig.json"])
    answerCommands(
      (command) => {
        assert.ok(command.args.includes("--showConfig"));
        selected.push(command.binary);
        binary = second;
        return { stdout: '{"compilerOptions":{"strict":true}}' };
      },
      () =>
        assert.throws(
          () =>
            prepareExecution("main.ts", {
              cwd: root,
              cacheDir: path.join(root, "cache"),
              env,
              project,
              runtimeCache: false,
              passthrough: ["@flags.rsp"],
              onRuntimeDirectory: (run) => {
                selected.push(run.compiler);
                throw stop;
              },
            }),
          (error) => error === stop,
        ),
    );
  const prepared = reads;
  assert.equal(BuildExecution.selectCompiler({ env }, root).binary, second);
  const selection = reads - prepared;
  const options = { binary: path.join(root, "missing"), cwd: root, env };
  const file = path.join(root, "main.ts");
  assert.throws(
    () => runSingleFileEmit({ ...options, file }),
    /explicit tsgo binary/,
  );
  assert.throws(
    () =>
      buildSingleRootProject({
        checked: true,
        emitDir: path.join(root, "run", "emit"),
        key: "selection",
        options,
        projectRoot: root,
        role: "entry",
        source: file,
        tsconfig: path.join(root, "tsconfig.json"),
      }),
    /explicit tsgo binary/,
  );
  const rejected = reads - prepared - selection;
  const helpers: (string | undefined)[] = [];
  for (const resident of [false, true]) {
    let calls = 0;
    const context = {
      cwd: root,
      env: {
        get TTSC_BINARY() {
          return ++calls === 1 ? first : second;
        },
      },
    };
    const load = (call: { binary: string; env?: NodeJS.ProcessEnv }): never => {
      helpers.push(call.binary, call.env?.TTSC_BINARY);
      throw stop;
    };
    const plugins = Object.assign(load, { async: load, steps: load });
    assert.throws(
      () =>
        resident
          ? startResidentTransform(context, { plugins })
          : transformProjectInMemory(context, undefined, { plugins }),
      (error) => error === stop,
    );
  }
  assert.deepEqual(
    { selected, prepared, selection, rejected, helpers },
    {
      selected: [first, first, second, second],
      prepared: 2,
      selection: 0,
      rejected: 0,
      helpers: [first, first, first, first],
    },
    "inconsistent launch environments",
  );
  const base = { TTSC_TSGO_BINARY: first };
  const aliases = { ttsc_tsgo_binary: first, TTSC_TSGO_BINARY: second };
  for (const platform of ["linux", "win32"] as const) {
    const choose = (envOverrides: NodeJS.ProcessEnv, explicit?: string) =>
      resolveTsgo(
        { binary: explicit, cwd: root, env: base, envOverrides },
        { arch: process.arch, platform },
      ).binary;
    assert.equal(choose({}), first);
    assert.equal(choose(aliases), second);
    assert.equal(choose(aliases, first), first);
    assert.equal(
      choose({ ttsc_tsgo_binary: second }),
      platform === "win32" ? second : first,
    );
    assert.equal(
      SidecarEnvironment.read(base, "TTSC_TSGO_BINARY", platform, {
        TTSC_TSGO_BINARY: undefined,
      }),
      undefined,
    );
  }
}
