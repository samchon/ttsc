import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that seed searches skip jobs still awaiting outputs (#3534).
 *
 * Taking a park request releases admission before the final rename.
 *
 * 1. Write a producer's job before moving its outputs.
 * 2. Require zero document reads when seeking a seed.
 * 3. Put a linked candidate first and require zero reads again.
 * 4. Finish the move and require one read and the producer's script.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache issues both park requests. A rebuild asks for an emit seed without enabling adoption and reports its document reads.
 * @evidence contracts/testing.md#independent-expectations Only a real output directory can supply a seed. Its job needs one read and its script identifies the producer.
 * @evidence contracts/testing.md#distinguishing-cases Missing outputs must allow a later rename. Linked outputs must leave the next candidate usable. The parked integrity unit covers changed files.
 * @evidence contracts/testing.md#execution-ownership The discovered unit stages the two producers and their readers in one temporary tree without a compiler process.
 */
export function test_runtimebuildcache_skips_unfinished_seed_jobs(): void {
  const root = TestProject.tmpdir("ttsx-seed-");
  const request = {
    directory: path.join(root, "store"),
    identity: () => "project",
    admit: () => true,
    replay: () => undefined,
  };
  const plan = (text: string) => {
    const emitDir = path.join(root, text);
    const output = path.join(emitDir, "main.js");
    fs.mkdirSync(emitDir);
    let publication: RuntimeBuildCache.Publication | undefined;
    RuntimeBuildCache.run({
      ...request,
      emitDir,
      defer: (pending) => (publication = pending),
      build: () => {
        fs.writeFileSync(output, text);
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
    const park = publication?.request();
    assert.ok(park?.job);
    return { ...park, text };
  };
  const seek = (name: string) => {
    const emitDir = path.join(root, name);
    fs.mkdirSync(emitDir);
    let reads: number | undefined;
    let seed: string | undefined;
    RuntimeBuildCache.run({
      ...request,
      emitDir,
      incremental: true,
      onDecision: ({ reason, documentReads }) => {
        if (reason === "producer-failed") reads = documentReads;
      },
      build: (incremental) => {
        if (incremental!.seedEmit!() !== undefined)
          seed = fs.readFileSync(path.join(emitDir, "main.js"), "utf8");
        return { status: 1, stdout: "", stderr: "", diagnostics: [] };
      },
    });
    return { reads, seed };
  };
  let producer = plan("one");
  let linked = plan("two");
  // The search visits the larger name first, even on a shared clock tick.
  if (producer.parked > linked.parked) [producer, linked] = [linked, producer];
  const writeJob = ({ parked, job }: RuntimeBuildCache.ParkRequest) => {
    fs.mkdirSync(parked, { recursive: true });
    fs.writeFileSync(path.join(parked, "job.json"), JSON.stringify(job));
  };
  writeJob(producer);
  const before = seek("before");
  assert.equal(before.reads, 0, "seed search read an unfinished job");
  assert.equal(before.seed, undefined);
  writeJob(linked);
  const link = path.join(linked.parked, "outputs");
  fs.symlinkSync(linked.outputs, link, "junction");
  assert.deepEqual(seek("linked"), { reads: 0, seed: undefined });
  fs.renameSync(producer.outputs, path.join(producer.parked, "outputs"));
  assert.deepEqual(seek("after"), { reads: 1, seed: producer.text });
}
