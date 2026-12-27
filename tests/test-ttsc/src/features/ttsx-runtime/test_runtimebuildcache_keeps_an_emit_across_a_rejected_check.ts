import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored check failure preserves the last parked success.
 *
 * Reverting an edit should restore the script without another compile.
 *
 * 1. Park a script, then reject an edit twice and require one failed check.
 * 2. Undo the edit and require the old script with no compile.
 * 3. Complete a different script, then damage it and require a fresh build.
 *
 * @evidence contracts/testing.md#behavioral-verification The real store parks scripts, publishes a failed verdict, replays its proof and adopts a valid park.
 * @evidence contracts/testing.md#independent-expectations The producer records each input it checked. Rejected input has no output and each successful input has its own bytes.
 * @evidence contracts/testing.md#distinguishing-cases A matching rejection, reverted inputs, successful replacement and damaged replacement distinguish the retention and reuse decisions.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this function and supplies a private temporary folder. The producer runs entirely in process.
 */
export function test_runtimebuildcache_keeps_an_emit_across_a_rejected_check(): void {
  const root = TestProject.tmpdir("ttsx-check-");
  const directory = path.join(root, "store");
  const builds: string[] = [];
  let sequence = 0;
  const request = (input: string) => {
    const emitDir = path.join(root, String(++sequence));
    fs.mkdirSync(emitDir);
    const output = path.join(emitDir, "main.js");
    let pending: RuntimeBuildCache.Publication | undefined;
    const result = RuntimeBuildCache.run({
      directory,
      emitDir,
      identity: () => "dependency",
      admit: () => true,
      storable: (value) => value.status === 0 || value.checkFailed === true,
      replay: (value) => (value.stdout === input ? undefined : "main.ts"),
      recordParked: (value) => value,
      defer: (publication) => {
        pending = publication;
      },
      build: () => {
        builds.push(input);
        const report = {
          stdout: input,
          stderr: "",
          diagnostics: [],
          compilerObservations: {},
        };
        if (input === "invalid")
          return {
            ...report,
            status: 1,
            processCompletedNormally: true,
            typeScriptDiagnosticsReported: true,
            checkFailed: true,
          };
        fs.writeFileSync(output, input);
        return {
          ...report,
          status: 0,
          emittedSources: { [output]: [path.join(root, "main.ts")] },
        };
      },
    });
    if (input === "invalid") {
      assert.equal(result.checkFailed, true);
      assert.equal(fs.existsSync(output), false);
      assert.equal(pending, undefined);
    } else {
      assert.equal(result.status, 0);
      assert.equal(fs.readFileSync(output, "utf8"), input);
      assert.ok(pending);
      pending.park();
    }
  };
  request("first");
  request("invalid");
  request("invalid");
  assert.deepEqual(builds, ["first", "invalid"]);
  request("first");
  assert.deepEqual(builds, ["first", "invalid"], "check failure erased park");
  request("second");
  const pending = fs.readdirSync(directory).find((n) => n.endsWith(".pending"));
  assert.ok(pending);
  const container = path.join(directory, pending);
  const [parked, ...others] = fs.readdirSync(container);
  assert.ok(parked);
  assert.deepEqual(others, []);
  fs.writeFileSync(path.join(container, parked, "outputs", "main.js"), "bad");
  request("second");
  assert.deepEqual(builds, ["first", "invalid", "second", "second"]);
}
