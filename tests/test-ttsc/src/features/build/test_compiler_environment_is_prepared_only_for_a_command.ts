import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies when a compiler request reads its environment (#3491).
 *
 * 1. Choose an explicit compiler, emit, check and run a terminal command.
 * 2. Ask for a resident check without a host. Accept a resident reply and then
 *    decline one to require a fresh spawn.
 * 3. Show a response file and emit with the same environment. Emit again after the
 *    caller changes its value.
 * 4. Change the value after reporting options for direct and resident checks and a
 *    resident emit. Each command must see its report's value.
 *
 * @evidence contracts/testing.md#behavioral-verification BuildExecution selects and runs each command. A getter on the supplied overrides counts copies and the launch owners record the values they receive.
 * @evidence contracts/testing.md#independent-expectations Selecting an explicit compiler needs no environment. Each command needs one snapshot. The option report and emit of one request must agree.
 * @evidence contracts/testing.md#distinguishing-cases A resident hit has no second launch. A miss has one. An option cache hit on a later build cannot reuse an earlier environment.
 * @evidence contracts/testing.md#execution-ownership One temporary project supplies the compiler and arguments. The command and resident owners answer in process.
 */
export async function test_compiler_environment_is_prepared_only_for_a_command(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-env-"));
  const binary = path.join(root, "compiler");
  TestProject.writeFiles(root, {
    compiler: "",
    "tsconfig.json": '{"files":["main.ts"]}',
    "main.ts": "export {};",
    "flags.txt": "--strict",
  });
  let reads = 0;
  let value = "first";
  const received: string[] = [];
  const options: RunBuildOptions = {
    binary,
    cwd: root,
    plugins: false,
    emit: true,
    env: {
      get TTSC_TEST_PROJECTION() {
        reads++;
        return value;
      },
    },
    edges: {
      spawn: (program, _args, request) => {
        assert.equal(program, binary);
        received.push(`spawn ${request.env?.TTSC_TEST_PROJECTION}`);
        return {
          pid: 1,
          status: 0,
          signal: null,
          output: [],
          stdout: "",
          stderr: "",
        };
      },
    },
  };
  const select = (request: RunBuildOptions) =>
    BuildExecution.resolveExecutionContext(request);
  const execution = select(options);
  const timing = BuildTiming.createBuildTiming(options);
  const emit = (request: RunBuildOptions, context = execution) =>
    BuildExecution.runPreparedBuild(request, timing, context, request);
  const samples = [reads];
  assert.equal(emit(options).status, 0);
  samples.push(reads);
  const watch = BuildExecution.runWatchTypeCheck(
    select(options),
    options,
    undefined,
  );
  assert.equal(watch.status, 0);
  samples.push(reads);
  const terminal = BuildExecution.runProjectFreeTerminalFlag({
    ...options,
    tsconfig: "missing.json",
    passthrough: ["--all"],
  });
  assert.equal(terminal?.status, 0);
  samples.push(reads);
  const checked = { status: 0, diagnostics: [], stdout: "", stderr: "" };
  const unserved = select(options);
  assert.equal(
    await BuildExecution.residentWatchTypeCheck(unserved, options),
    undefined,
  );
  assert.equal(reads, samples.at(-1), "no host is asked, so nothing is read");
  for (const hit of [true, false]) {
    const request: RunBuildOptions = {
      ...options,
      residentCompile: async (command) => {
        received.push(`resident ${command.env.TTSC_TEST_PROJECTION}`);
        value = "next";
        return hit ? checked : undefined;
      },
    };
    value = "active";
    const result = await WatchInputPublication.runAsync(
      BuildExecution.runPreparedEmitSteps(
        request,
        select(request),
        checked,
        [],
        timing,
      ),
    );
    assert.equal(result.status, 0);
    samples.push(reads);
  }
  const response = { ...options, passthrough: ["@flags.txt"] };
  const context = select(response);
  value = "shown";
  answerCommands(
    (command) => {
      assert.ok(command.args.includes("--showConfig"));
      received.push(`show ${command.env.TTSC_TEST_PROJECTION}`);
      value = "later";
      return { stdout: '{"compilerOptions":{"strict":true}}' };
    },
    () => {
      assert.equal(emit(response, context).status, 0);
      samples.push(reads);
      assert.equal(emit(response, context).status, 0);
      samples.push(reads);
    },
  );
  assert.deepEqual(
    samples,
    [0, 1, 2, 3, 4, 6, 7, 8],
    "unused compiler environments",
  );
  assert.deepEqual(received, [
    "spawn first",
    "spawn first",
    "spawn first",
    "resident active",
    "resident active",
    "spawn next",
    "show shown",
    "spawn shown",
    "spawn later",
  ]);
  const resident: RunBuildOptions = {
    ...response,
    residentCompile: async (command) => {
      received.push(`resident ${command.env.TTSC_TEST_PROJECTION}`);
      return checked;
    },
  };
  for (const mode of ["check", "resident check", "resident emit"]) {
    const before = reads;
    received.length = 0;
    value = "original";
    const result = await answerCommands(
      (command) => {
        assert.ok(command.args.includes("--showConfig"));
        received.push(`show ${command.env.TTSC_TEST_PROJECTION}`);
        value = "changed";
        return { stdout: '{"compilerOptions":{"strict":true}}' };
      },
      () => {
        if (mode === "check")
          return BuildExecution.runWatchTypeCheck(
            select(response),
            response,
            undefined,
          );
        if (mode === "resident check")
          return BuildExecution.residentWatchTypeCheck(
            select(resident),
            resident,
          );
        return WatchInputPublication.runAsync(
          BuildExecution.runPreparedEmitSteps(
            resident,
            select(resident),
            checked,
            [],
            timing,
          ),
        );
      },
    );
    assert.equal(result?.status, 0, mode);
    assert.equal(reads - before, 1, `duplicate environment for ${mode}`);
    assert.deepEqual(received, [
      "show original",
      mode === "check" ? "spawn original" : "resident original",
    ]);
  }
}
