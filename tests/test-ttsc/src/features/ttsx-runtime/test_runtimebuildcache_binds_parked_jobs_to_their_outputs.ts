import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies parked jobs cannot serve a changed proof or changed output. The
 * names alone still match after an in-place script rewrite (#3392).
 *
 * 1. Park a script, its compiler observations and incremental state.
 * 2. Change one part of the parked build or leave all parts intact.
 * 3. Request adoption, inline publication or an incremental emit seed.
 * 4. Require the original build only for the intact population.
 *
 * @evidence contracts/testing.md#behavioral-verification The store parks real files and answers through all three readers. The unit counts builds and inspects served or seeded files.
 * @evidence contracts/testing.md#independent-expectations The producer writes a distinct script for each build. Changing its modification time makes the equal-size edit visible even on coarse filesystems.
 * @evidence contracts/testing.md#distinguishing-cases A changed proof of valid shape tests the checksum. A recomputed checksum cannot make an array a map. Script changes, new entries and replaced build information keep all original output names.
 * @evidence contracts/testing.md#execution-ownership This unit uses an in-process producer and one temporary tree. It needs no compiler process or installed package.
 */
export function test_runtimebuildcache_binds_parked_jobs_to_their_outputs(): void {
  const root = TestProject.tmpdir("ttsx-parked-integrity-");
  let sequence = 0;
  for (const mode of ["adoption", "publication", "seed"])
    for (const damage of [
      "script",
      "proof",
      "array",
      "extra",
      "state",
      "intact",
    ]) {
      const directory = path.join(root, `store-${++sequence}`);
      let builds = 0;
      const intact = damage === "intact";
      const request = (first: boolean): string => {
        const emitDir = path.join(root, `run-${++sequence}`);
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir);
        let publication: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          directory,
          emitDir,
          identity: () => "project",
          incremental: true,
          admit: () => true,
          recordParked: (result) => result,
          replay: () => (mode === "seed" ? "main.ts" : undefined),
          defer:
            first || mode !== "publication"
              ? (pending) => (publication = pending)
              : undefined,
          build: (incremental) => {
            if (!first && mode === "seed") {
              const seed = incremental!.seedEmit!();
              assert.equal(seed !== undefined, intact, damage);
              if (intact) assert.equal(fs.readFileSync(output, "utf8"), "v1");
              else assert.deepEqual(fs.readdirSync(emitDir), []);
            }
            fs.writeFileSync(output, `v${++builds}`);
            fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
            return {
              status: 0,
              diagnostics: [],
              stdout: "",
              stderr: "",
              compilerObservations: { [path.join(root, "main.ts")]: {} },
              emittedSources: { [output]: [path.join(root, "main.ts")] },
            };
          },
        });
        const text = fs.readFileSync(output, "utf8");
        if (first) {
          assert.ok(publication);
          assert.equal(publication.step(), false);
          publication.park();
        } else publication?.abandon();
        return text;
      };
      assert.equal(request(true), "v1");
      const pending = path.join(
        directory,
        fs.readdirSync(directory).find((name) => name.endsWith(".pending"))!,
      );
      const parked = path.join(pending, fs.readdirSync(pending)[0]!);
      const outputs = path.join(parked, "outputs");
      if (damage === "script") {
        const file = path.join(outputs, "main.js");
        fs.writeFileSync(file, "xx");
        fs.utimesSync(file, 100, 100);
      } else if (damage === "extra")
        fs.writeFileSync(path.join(outputs, "extra.js"), "xx");
      else if (damage === "state")
        fs.writeFileSync(path.join(outputs, ".ttsc.tsbuildinfo"), '{"x":1}');
      else if (!intact) {
        const file = path.join(parked, "job.json");
        const job = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(job.recorded, true);
        job.result.compilerObservations = damage === "array" ? [] : {};
        if (damage === "array") {
          delete job.checksum;
          job.checksum = crypto
            .createHash("sha256")
            .update(JSON.stringify(job))
            .digest("hex");
        }
        fs.writeFileSync(file, JSON.stringify(job));
      }
      const reused = intact && mode !== "seed";
      assert.equal(
        request(false),
        reused ? "v1" : "v2",
        `changed parked ${damage} reached ${mode}`,
      );
      assert.equal(builds, reused ? 1 : 2);
    }
}
