import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored rejection answers the environment that produced it, and
 * only while it names no outputs.
 *
 * A rejected check writes nothing. A rejection served to another environment
 * stops a program that compiles there, and one beside outputs is no rejection.
 *
 * 1. Reject a check that reads one variable, and ask for it again.
 * 2. Ask with another value, then with the first one.
 * 3. Put an output into the stored bundle and require another check.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache stores the rejection and answers later requests from its files.
 * @evidence contracts/testing.md#independent-expectations The checker lists the values it was run for, and its message names the value.
 * @evidence contracts/testing.md#distinguishing-cases The same value is answered without a check and another one is not. The changed bundle keeps the checksum of its record, so only its content refuses it.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export function test_runtimebuildcache_answers_a_rejected_check_per_environment(): void {
  const root = TestProject.tmpdir("ttsx-rejected-environment-");
  const directory = path.join(root, "store");
  const checks: string[] = [];
  let sequence = 0;
  const request = (mode: string): void => {
    const emitDir = path.join(root, `run-${++sequence}`);
    fs.mkdirSync(emitDir);
    const result = RuntimeBuildCache.run({
      directory,
      emitDir,
      identity: () => "check",
      environmentValue: () => mode,
      admit: (stored) => stored.environmentInputs?.MODE === mode,
      storable: (value) => value.status === 0 || value.checkFailed === true,
      replay: () => undefined,
      build: () => {
        checks.push(mode);
        return {
          status: 1,
          stdout: `rejected for ${mode}`,
          stderr: "",
          diagnostics: [],
          processCompletedNormally: true,
          typeScriptDiagnosticsReported: true,
          checkFailed: true,
          compilerObservations: {},
          environmentInputs: { MODE: mode },
        };
      },
    });
    assert.equal(result.checkFailed, true);
    assert.equal(result.stdout, `rejected for ${mode}`);
    assert.deepEqual(fs.readdirSync(emitDir), []);
  };
  request("on");
  request("on");
  assert.deepEqual(checks, ["on"]);

  const stored = (suffix: string): string =>
    path.join(
      directory,
      fs.readdirSync(directory).find((name) => name.endsWith(suffix))!,
    );
  const bundle = stored(".bundle");
  const [header] = fs.readFileSync(stored(".json"), "utf8").split("\n");
  request("off");
  request("off");
  request("on");
  assert.deepEqual(checks, ["on", "off"]);

  fs.rmSync(bundle);
  RuntimeEmitBundle.archive(
    bundle,
    [["main.js", Buffer.from("emitted")]],
    JSON.parse(header!).hash,
  );
  request("on");
  assert.deepEqual(checks, ["on", "off", "on"]);
  RuntimeEmitBundle.release();
}
