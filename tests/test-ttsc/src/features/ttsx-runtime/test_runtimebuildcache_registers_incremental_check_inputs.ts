import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a check can find its previous state without a published emit.
 * A failed build used to save that state under an unreachable key (#3362).
 *
 * 1. Write check state on failure or abandon a deferred publication.
 * 2. Repeat the request, change MODE, then restore its original value.
 * 3. Throw after a private edit and check cleanup and the next seed.
 * 4. Omit all state and require no registration.
 *
 * @evidence contracts/testing.md#behavioral-verification The real store passes a private check directory and a standalone seed operation to each producer. Every request must build.
 * @evidence contracts/testing.md#independent-expectations Only MODE selects the authored state. Each producer writes the next value after reading its predecessor. A thrown producer reports no reads and must leave the previous value intact.
 * @evidence contracts/testing.md#distinguishing-cases Separate stores isolate session files, standalone compiler state and a deferred emit. The empty case catches unconditional registration.
 * @evidence contracts/testing.md#execution-ownership This unit runs in-process producers over private test directories and abandons every offered publication.
 */
export function test_runtimebuildcache_registers_incremental_check_inputs(): void {
  const root = TestProject.tmpdir("ttsx-check-inputs-");
  let sequence = 0;
  for (const lane of ["session", "standalone", "defer", "empty"]) {
    const directory = path.join(root, lane);
    fs.mkdirSync(directory);
    const request = (
      mode: string,
      expected: string | undefined,
      next: string,
    ): void => {
      const runDir = path.join(root, `run-${++sequence}`);
      const emitDir = path.join(runDir, "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      let check: string | undefined;
      let builds = 0;
      const run = () =>
        RuntimeBuildCache.run({
          directory,
          runDir,
          emitDir,
          incremental: true,
          identity: () => "build",
          environmentValue: (name) => (name === "MODE" ? mode : undefined),
          replay: () => undefined,
          admit: () => true,
          defer: (pending) => pending.abandon(),
          build: (incremental) => {
            builds++;
            let previous: string | undefined;
            if (lane === "standalone") {
              const file = path.join(emitDir, ".ttsc.tsbuildinfo");
              if (incremental!.seedCheckOnly!())
                previous = JSON.parse(fs.readFileSync(file, "utf8")).version;
              fs.writeFileSync(file, JSON.stringify({ version: next }));
            } else {
              check = incremental!.checkDir!();
              assert.ok(check);
              const file = path.join(check, "lint-state.json");
              if (fs.existsSync(file)) previous = fs.readFileSync(file, "utf8");
              if (lane !== "empty") fs.writeFileSync(file, next);
            }
            assert.equal(
              previous,
              expected,
              "incremental check forgot its environment",
            );
            if (next === "throw") throw new Error("check interrupted");
            if (lane === "defer")
              fs.writeFileSync(path.join(emitDir, "main.js"), next);
            return {
              status: lane === "defer" ? 0 : 1,
              environmentInputs: { MODE: mode },
              diagnostics: [],
              stdout: "",
              stderr: "",
            };
          },
        });
      if (next === "throw") assert.throws(run, /check interrupted/);
      else assert.equal(run().status, lane === "defer" ? 0 : 1);
      assert.equal(builds, 1);
      if (check !== undefined) assert.equal(fs.existsSync(check), false);
    };
    request("on", undefined, "first");
    if (lane === "empty") {
      const entries = fs.readdirSync(directory);
      assert.ok(!entries.some((name) => name.endsWith(".environment")));
      continue;
    }
    request("on", "first", "second");
    request("off", undefined, "other");
    request("on", "second", "throw");
    request("on", "second", "third");
    request("off", "other", "fourth");
  }
}
