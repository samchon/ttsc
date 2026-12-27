import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies stale inputs stop lookup before the bundle index is needed.
 * Inspecting it first hid moved inputs when both files changed (#3329).
 *
 * 1. Store an emit with build information and damage its bundle.
 * 2. Move an input and require its refusal and replay priority.
 * 3. Restore the input and require the damaged bundle to fail validation.
 * 4. Repair the bundle during replay and use it for delivery and a later seed.
 *
 * @evidence contracts/testing.md#behavioral-verification The cache reads a real damaged header and persists the moved path. Replacing the header during replay distinguishes inspection before replay from inspection afterward.
 * @evidence contracts/testing.md#independent-expectations The producer writes known bytes once. Failed rebuilds leave the original record in place. The changed path comes from the fixture.
 * @evidence contracts/testing.md#distinguishing-cases Stale and current records meet the same damage. Only a repaired bundle serves a hit or supplies a seed after a miss.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary store and private emit directories. The producer runs in process.
 */
export function test_runtimebuildcache_checks_inputs_before_bundle_inspection(): void {
  const root = TestProject.tmpdir("ttsx-index-order-");
  const directory = path.join(root, "store");
  const source = path.join(root, "main.ts");
  let sequence = 0;
  const request = (
    mode: "publish" | "stale" | "current" | "seed",
    duringReplay?: () => void,
  ) => {
    const emitDir = path.join(root, `run-${++sequence}`);
    const output = path.join(emitDir, "main.js");
    fs.mkdirSync(emitDir);
    const decisions: string[] = [];
    let reads = 0;
    let priority: readonly string[] | undefined;
    let seed: string | undefined;
    const result = RuntimeBuildCache.run({
      directory,
      emitDir,
      incremental: mode === "seed",
      identity: () => "project",
      admit: () => true,
      replay: (_stored, _emit, first) => {
        priority = first;
        duringReplay?.();
        return mode === "stale" || mode === "seed" ? source : undefined;
      },
      onDecision: ({ reason, outcome, documentReads }) => {
        reads = documentReads;
        decisions.push(reason ?? outcome);
      },
      build: (incremental) => {
        assert.deepEqual(fs.readdirSync(emitDir), []);
        if (mode === "publish") {
          fs.writeFileSync(output, "original");
          fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
        } else if (incremental?.seedEmit?.() !== undefined)
          seed = fs.readFileSync(output, "utf8");
        return {
          status: mode === "publish" ? 0 : 1,
          diagnostics: [],
          stdout: "",
          stderr: "",
          compilerObservations: { [source]: {} },
          emittedSources: { [output]: [source] },
        };
      },
    });
    if (result.status === 0)
      assert.equal(fs.readFileSync(output, "utf8"), "original");
    return { decision: decisions[0], priority, reads, seed };
  };

  request("publish");
  const stored = (extension: string) =>
    path.join(
      directory,
      fs.readdirSync(directory).find((name) => name.endsWith(extension))!,
    );
  const bundle = stored(".bundle");
  const intact = fs.readFileSync(bundle);
  fs.writeFileSync(bundle, "torn");
  assert.equal(
    request("stale").decision,
    "input-proof-failed",
    "a stale input must refuse the record before bundle inspection",
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(stored(".moved.json"), "utf8")), [
    source,
  ]);
  const damaged = request("current");
  assert.deepEqual(damaged.priority, [source]);
  assert.equal(damaged.decision, "document-validation-failed");
  assert.equal(request("seed").seed, undefined);
  assert.equal(
    request("current", () => fs.writeFileSync(bundle, intact)).decision,
    "reused",
  );
  const seeded = request("seed");
  assert.equal(seeded.decision, "input-proof-failed");
  assert.equal(seeded.seed, "original");
  assert.equal(seeded.reads, 1);
}
