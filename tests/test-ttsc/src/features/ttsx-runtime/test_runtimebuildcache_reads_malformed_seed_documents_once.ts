import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a seed search reuses a parse refusal only for the same file (#3546).
 *
 * 1. Publish a compiler emit and replace its record with malformed bytes.
 * 2. Restore the valid record during the build or leave the damage in place.
 * 3. Request a seed and count reads through the producer's last decision.
 *
 * @evidence contracts/testing.md#behavioral-verification A failed lookup and a compiler seed search visit the same real store in one request. A rename supplies a replacement between the two visits.
 * @evidence contracts/testing.md#independent-expectations Unchanged bytes need one read. Only a replacement supplies the authored script and requires another read.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary and managed records exercise the same seed search. A damaged managed park also stays available for a later repair.
 * @evidence contracts/testing.md#execution-ownership The discovered unit uses a temporary store and in-process build callbacks without a compiler.
 */
export function test_runtimebuildcache_reads_malformed_seed_documents_once(): void {
  for (const mode of ["ordinary", "managed", "parked"])
    for (const repair of [false, true]) {
      const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-parse-"));
      const directory = path.join(root, "runtime-builds");
      const common = {
        directory,
        canChange:
          mode === "ordinary"
            ? undefined
            : (folder: string) => systemRuntimeRunCanChange(folder, root, []),
        identity: () => "same request",
        admit: () => true,
        replay: () => undefined,
      };
      const runDir = path.join(root, "project", "producer");
      const emitDir = path.join(runDir, "fs", "out");
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      let publication: RuntimeBuildCache.Publication | undefined;
      RuntimeBuildCache.run({
        ...common,
        runDir,
        emitDir,
        defer:
          mode === "parked" ? (pending) => (publication = pending) : undefined,
        build: () => {
          fs.writeFileSync(output, "original");
          fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            emittedSources: { [output]: [path.join(root, "main.ts")] },
          };
        },
      });
      publication?.park();
      const stored = (suffix: string) =>
        path.join(
          directory,
          fs.readdirSync(directory).find((name) => name.endsWith(suffix))!,
        );
      const file = (() => {
        if (mode !== "parked") return stored(".json");
        const parks = stored(".pending");
        return path.join(parks, fs.readdirSync(parks)[0]!, "job.json");
      })();
      const intact = path.join(root, "valid");
      fs.renameSync(file, intact);
      fs.writeFileSync(file, "{\n{");

      const target = path.join(root, "project", "reader", "fs");
      fs.mkdirSync(target, { recursive: true });
      let reads: number | undefined;
      let seed: string | undefined;
      RuntimeBuildCache.run({
        ...common,
        emitDir: target,
        incremental: true,
        recordParked: (result) => result,
        onDecision: ({ reason, documentReads }) => {
          if (reason === "producer-failed") reads = documentReads;
        },
        build: (incremental) => {
          if (repair) fs.renameSync(intact, file);
          if (incremental!.seedEmit!() !== undefined)
            seed = fs.readFileSync(path.join(target, "main.js"), "utf8");
          return { status: 1, diagnostics: [], stdout: "", stderr: "" };
        },
      });
      assert.equal(reads, repair ? 2 : 1, "seed reread malformed bytes");
      assert.equal(seed, repair ? "original" : undefined);
    }
}
