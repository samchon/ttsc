import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the publication budget includes the actual encoded index.
 *
 * 1. Measure archives with a single file, many short names and a foreign map.
 * 2. Refuse a publication one byte below its size and count the bodies read.
 * 3. Publish at the exact limit and reuse it in a second directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The store walks actual files and reports its publication and reuse decisions.
 * @evidence contracts/testing.md#independent-expectations The filesystem supplies the archive length. Only the owner digest varies between the reference and the build, with fixed width.
 * @evidence contracts/testing.md#distinguishing-cases Fixed metadata dominates one output. Many small outputs expose excessive estimates. A foreign map changes the encoded flag by one byte.
 * @evidence contracts/testing.md#execution-ownership Temporary files and an in-process producer require no compiler or launcher.
 */
export function test_runtimebuildcache_counts_the_encoded_bundle(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-size-"));
  const ledger = new TestFailureLedger();
  for (const kind of ["single", "many", "external"]) {
    const text =
      "x".repeat(8192) +
      (kind === "external" ? "\n//# sourceMappingURL=other.map" : "");
    const files: [string, Buffer][] = [["main.js", Buffer.from(text)]];
    if (kind === "many")
      for (let i = 0; i < 48; i++)
        files.push([path.join("z", `file-${i}`), Buffer.alloc(0)]);
    const sample = path.join(root, kind + ".emit");
    RuntimeEmitBundle.archive(sample, files, "a".repeat(64));
    const size = fs.statSync(sample).size;
    for (const delta of [-1, 0])
      ledger.row(`${kind} ${delta}`, () => {
        const directory = path.join(root, `${kind}-${delta}`);
        let builds = 0;
        const request = (turn: number) => {
          const emitDir = directory + "-run-" + turn;
          fs.mkdirSync(emitDir);
          const decisions: {
            outcome: string;
            reason?: string;
            outputReads: number;
          }[] = [];
          RuntimeBuildCache.run({
            directory,
            emitDir,
            maxBytes: size + delta,
            onDecision: (decision) => decisions.push(decision),
            identity: () => kind,
            replay: () => undefined,
            admit: () => true,
            build: () => {
              builds++;
              for (const [name, bytes] of files) {
                const file = path.join(emitDir, name);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, bytes);
              }
              return {
                status: 0,
                diagnostics: [],
                stdout: "",
                stderr: "",
                compilerObservations: {},
                emittedSources: {
                  [path.join(emitDir, "main.js")]: [path.join(root, "main.ts")],
                },
              };
            },
          });
          return decisions.at(-1)!;
        };
        const first = request(1);
        if (delta < 0) {
          assert.equal(first.reason, "document-byte-limit", "index budget");
          if (kind !== "external") assert.equal(first.outputReads, 0);
        } else {
          assert.equal(first.outcome, "recorded");
          assert.equal(request(2).outcome, "reused");
          assert.equal(builds, 1);
        }
      });
  }
  ledger.throwIfFailed("encoded bundle size");
}
