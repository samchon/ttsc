import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored build is proven once for a request, when it is looked up.
 *
 * Restoring reads no input. Inputs that move after the lookup belong to the
 * proof of the next run, and a second proof would ask every input again and
 * turn this run into a second compile.
 *
 * 1. Store a build.
 * 2. Request it with an input that moves after the first proof.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache stores and restores real files; the calls of its producer and of its proof are counted.
 * @evidence contracts/testing.md#independent-expectations The proof holds at its first call only, so a second call would build.
 * @evidence contracts/testing.md#distinguishing-cases A run that gets one artifact and a run that gets files are delivered by different code.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export function test_a_hit_is_proven_once_before_it_is_delivered(): void {
  for (const bundle of [true, false]) {
    const root = TestProject.tmpdir("ttsx-proven-once-");
    let builds = 0;
    let proofs = 0;
    const run = (name: string) => {
      const emitDir = path.join(root, name);
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir);
      proofs = 0;
      return RuntimeBuildCache.run({
        directory: path.join(root, "store"),
        emitDir,
        bundle,
        identity: () => "stable",
        replay: () =>
          ++proofs > 1 && name === "moving" ? "main.ts" : undefined,
        admit: () => true,
        build: () => {
          ++builds;
          fs.writeFileSync(output, "built");
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [path.join(root, "main.ts")] },
            compilerObservations: {},
          };
        },
      });
    };
    run("cold");
    const moving = run("moving");
    assert.deepEqual([builds, proofs], [1, 1], `bundle: ${bundle}`);
    assert.equal(moving.bundledOutputs === true, bundle);
  }
}
