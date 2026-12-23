import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";

type Reading = PluginBuildEnvironmentWitness.Record;

/**
 * Verifies that two readings of one input prove their combination only when
 * they agree.
 *
 * A build environment is composed from several readings. If the later of two
 * different ones simply replaced the earlier, the result would match the disk
 * and be kept, although a part of it was computed from what is gone.
 *
 * 1. Join readings that agree and readings that differ.
 * 2. Read an executable twice into one record, unchanged and changed.
 * 3. Offer a clock that can date the executable to a record of its bytes.
 * 4. Ask whether an earlier reading covers a new one.
 * 5. Keep the last state each path was seen in, for the comparison of a retry.
 * 6. Join two states of a file whose change time or modification time moved.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls PluginBuildEnvironmentWitness.join, executableDigest, holds, hasChanged, covers and retainForRecovery.
 * @evidence contracts/testing.md#independent-expectations The variables and the file bytes are authored, so whether a record can hold follows from them; every verdict is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Equal against different values, both checked under each value, a missing against a contradicting row, an unsettled against a settled clock, a refusal before against after a state, and a moved change time in either order against a moved modification time.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process. The variables are parameters and one temporary folder owns the executable.
 */
export function test_build_environment_readings_are_joined_without_lending_proof(): void {
  const {
    add,
    addEnvironment,
    covers,
    executableDigest,
    hasChanged,
    holds,
    join,
    refuse,
    requireToolchainProbe,
    retainForRecovery,
  } = PluginBuildEnvironmentWitness;
  const variables = (values: Record<string, string>): Reading => {
    const reading: Reading = new Map();
    for (const [name, value] of Object.entries(values))
      addEnvironment(reading, name, value);
    return reading;
  };
  const holdsUnder = (reading: Reading, env: NodeJS.ProcessEnv): boolean =>
    holds(reading, undefined, undefined, undefined, { env, platform: "linux" });

  // 1. A contradiction stays one, whatever is read afterwards.
  const joined = variables({ A: "1" });
  join(joined, variables({ A: "1", B: "2" }));
  assert.equal(holdsUnder(joined, { A: "1", B: "2" }), true);
  assert.equal(holdsUnder(joined, { A: "1" }), false);
  for (const later of ["2", "1"]) {
    join(joined, variables({ A: later }));
    for (const A of ["1", "2"])
      assert.equal(holdsUnder(joined, { A, B: "2" }), false);
  }

  // 2. The bytes of two reads are one proof only when they are equal.
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-witness-"));
  const tool = path.join(root, "tool");
  const digest = (bytes: string) =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  fs.writeFileSync(tool, "first");
  const bytes: Reading = new Map();
  for (let time = 0; time < 2; time++)
    assert.equal(executableDigest(tool, bytes), digest("first"));
  assert.equal(bytes.size, 1);
  assert.equal(holds(bytes), true);
  const moved: Reading = new Map(bytes);
  fs.writeFileSync(tool, "second");
  assert.equal(executableDigest(tool, moved), digest("second"));
  assert.equal(moved.size, 1);
  assert.equal(holds(moved), false);
  fs.writeFileSync(tool, "first");
  assert.equal(holds(moved), false);

  // 3. Once a clock can date the file, its bytes are no longer read for proof.
  const { ctimeNs, dev } = fs.statSync(tool, { bigint: true });
  const dated = (reference: bigint): boolean =>
    holds(bytes, undefined, undefined, new Map([[dev, reference]]));
  assert.equal(dated(ctimeNs), true);
  assert.equal(dated(ctimeNs + 10n ** 12n), false);

  // 4. An earlier reading speaks for a new one that asks nothing else.
  const prior = variables({ A: "1", B: "2" });
  assert.equal(covers(prior, variables({ A: "1" })), true);
  assert.equal(covers(prior, prior), true);
  assert.equal(covers(prior, variables({ A: "2" })), false);
  assert.equal(covers(prior, variables({ A: "1", C: "3" })), false);
  requireToolchainProbe(prior);
  assert.equal(covers(prior, variables({ A: "1" })), false);

  // 5. A refusal names a path to watch and hides no state seen before it.
  const seen: Reading = new Map();
  add(seen, tool);
  const state = seen.get(tool);
  const refused: Reading = new Map();
  refuse(refused, tool);
  const refusal = refused.get(tool);
  assert.notEqual(state, refusal);
  const kept: Reading = new Map();
  for (const [observed, expected] of [
    [refused, refusal],
    [seen, state],
    [refused, state],
    [new Map([[tool, "a later state"]]), "a later state"],
    [variables({ A: "1" }), "a later state"],
  ] as const) {
    retainForRecovery(kept, observed);
    assert.deepEqual([...kept], [[tool, expected]]);
  }

  // 6. A state is device, inode, mode, size, modification and change time.
  const [device, inode, mode, size, written, changed] = state!.split(":");
  const file = [device, inode, mode, size];
  const present = [...file, written, changed].join(":");
  const linked = [...file, written, BigInt(changed!) - 1n].join(":");
  const edited = [...file, BigInt(written!) - 1n, changed].join(":");
  for (const [name, first, second, expected, moved] of [
    ["linked between", linked, present, linked, false],
    ["linked before", present, linked, linked, false],
    ["edited between", edited, present, refusal, false],
    ["edited before both", edited, edited, edited, true],
  ] as const) {
    const both: Reading = new Map([[tool, first]]);
    join(both, new Map([[tool, second]]));
    assert.equal(both.get(tool), expected, name);
    assert.equal(holds(both), false, name);
    assert.equal(hasChanged(both), moved, name);
  }
}
