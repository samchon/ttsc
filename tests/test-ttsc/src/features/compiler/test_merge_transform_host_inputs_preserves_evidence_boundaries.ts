import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { mergeHostInputs } from "../../../../../packages/ttsc/src/compiler/internal/mergeHostInputs";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that transform stages join only compatible, current witnesses.
 *
 * A deferred plugin config can gain proof from its reader. Conflicting or stale
 * observations must never acquire authority from another stage.
 *
 * 1. Join six regular files with a missing candidate and duplicate declarations.
 * 2. Compare a deferred gap that is filled or stays, an ordinary gap and a direct
 *    contradiction.
 * 3. Give one file another physical path, then other bytes. Each ends its own
 *    evidence alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The join returns ordered paths and separate content and realpath records for the current stage boundary.
 * @evidence contracts/testing.md#independent-expectations SHA256 of authored text, native realpath and explicit null for an absent file supply the expected evidence.
 * @evidence contracts/testing.md#distinguishing-cases Six siblings exercise batch eligibility on POSIX. Witnesses conflict independently. An unavailable value differs from an explicit missing-file observation.
 * @evidence contracts/testing.md#execution-ownership This compiler unit uses ordinary files under TestProject's temporary root and a direct helper call. No compiler or plugin host runs.
 */
export function test_merge_transform_host_inputs_preserves_evidence_boundaries(): void {
  const root = TestProject.tmpdir("ttsc-transform-proof-");
  const files = Array.from({ length: 6 }, (_, i) => path.join(root, i + ".ts"));
  const missing = path.join(root, "z.ts");
  const digest = createHash("sha256").update("original").digest("hex");
  const hashes: Record<string, string | null> = { [missing]: null };
  const targets: Record<string, string | null> = { [missing]: null };
  for (const file of files) {
    fs.writeFileSync(file, "original");
    hashes[file] = digest;
    targets[file] = fs.realpathSync.native(file);
  }
  const file = files[0]!;
  const stage = {
    hostInputs: [missing, ...files, file],
    hostInputHashes: hashes,
    hostInputRealpaths: targets,
  };
  const joined = mergeHostInputs(stage, stage, "both");
  assert.deepEqual(joined.hostInputs, [...files, missing]);
  assert.deepEqual(joined.hostInputHashes, hashes);
  assert.deepEqual(joined.hostInputRealpaths, targets);
  const gap = { hostInputs: [file] };
  assert.ok(
    !Object.hasOwn(
      mergeHostInputs(gap, stage, "neither").hostInputHashes,
      file,
    ),
  );
  assert.equal(
    mergeHostInputs(gap, stage, "both", [file]).hostInputHashes[file],
    digest,
  );
  // A deferred proof that no stage supplied stays missing.
  assert.ok(
    !Object.hasOwn(
      mergeHostInputs(gap, {}, "both", [file]).hostInputHashes,
      file,
    ),
  );
  const moved = mergeHostInputs(
    {
      ...stage,
      hostInputRealpaths: { ...targets, [file]: targets[files[1]!]! },
    },
    {},
    "first",
  );
  assert.ok(!Object.hasOwn(moved.hostInputRealpaths, file));
  assert.equal(moved.hostInputHashes[file], digest);
  const conflict = { ...gap, hostInputHashes: { [file]: "different" } };
  assert.ok(
    !Object.hasOwn(
      mergeHostInputs(conflict, stage, "both", [file]).hostInputHashes,
      file,
    ),
  );
  fs.writeFileSync(file, "changed");
  const stale = mergeHostInputs(stage, {}, "first");
  assert.ok(!Object.hasOwn(stale.hostInputHashes, file));
  assert.equal(stale.hostInputRealpaths[file], targets[file]);
  assert.equal(
    mergeHostInputs(undefined, stage, "first").hostInputHashes[file],
    digest,
  );
  assert.ok(
    !Object.hasOwn(
      mergeHostInputs(stage, gap, "neither").hostInputRealpaths,
      file,
    ),
  );
}
