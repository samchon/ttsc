import assert from "node:assert/strict";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { TsgoArguments } from "../../../../../packages/ttsc/src/compiler/internal/build/TsgoArguments";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the source map a run needs is asked for before the user's own
 * flags, because the compiler lets the last spelling of an option win.
 *
 * 1. Force each kind of map and require its flag with an explicit value, which no
 *    following token can take over.
 * 2. Forward the opposite value and require it behind the forced one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production composer writes the arguments that a native host receives.
 * @evidence contracts/testing.md#independent-expectations Each argument list is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases An inline map, an external map and an external map that the user turns off give three lists.
 * @evidence contracts/testing.md#execution-ownership One temporary project without plugins; no compiler starts.
 */
export function test_a_forced_source_map_precedes_the_users_flags(): void {
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: TestProject.createProject({ "tsconfig.json": '{"files":[]}' }),
    plugins: false,
  });
  const ledger = new TestFailureLedger();
  const rows: readonly [RunBuildOptions, string[]][] = [
    [{ forceRuntimeSourceMap: "inline" }, ["--inlineSourceMap", "true"]],
    [{ forceRuntimeSourceMap: "external" }, ["--sourceMap", "true"]],
    [
      {
        forceRuntimeSourceMap: "external",
        passthrough: ["--sourceMap", "false"],
      },
      ["--sourceMap", "true", "--sourceMap", "false"],
    ],
  ];
  for (const [options, expected] of rows)
    ledger.row(JSON.stringify(options), () =>
      assert.deepEqual(
        JSON.parse(
          TsgoArguments.createNativeBuildTsgoArgs(execution, options)!,
        ),
        expected,
      ),
    );
  ledger.throwIfFailed("A forced source map was asked for wrongly");
}
