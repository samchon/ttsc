import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";

/**
 * Verifies Metro keys retain disjoint worker inputs after compaction.
 *
 * A missing recorder document can otherwise make a changed dependency reuse an
 * old transform even though the project's own source is unchanged.
 *
 * 1. Key one project before its workers discover external inputs.
 * 2. Record a file, a missing candidate and an environment read in two workers.
 * 3. Compact and require a reusable key with both workers' inputs.
 * 4. Change each recorded input independently and compare with an unread edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder writes both worker documents. The production reader, compactor and key owner consume them from an isolated filesystem root.
 * @evidence contracts/testing.md#independent-expectations Authored bytes, a known missing path and literal environment values determine expected reuse. A hex check disallows satisfying a change assertion with a nonce.
 * @evidence contracts/testing.md#distinguishing-cases First discovery taints the old key, compaction retains the union, and each relevant edit rekeys independently. Out-of-walk unread bytes and an unobserved variable leave the key unchanged.
 * @evidence contracts/testing.md#execution-ownership The Metro unit runner discovers this function by filename. Prepared observations stand in for worker deliveries and start no Metro process or native compiler.
 */
export function test_cache_key_tracks_compacted_worker_inputs(): void {
  const base = fs.realpathSync.native(TestProject.tmpdir("ttsc-metro-inputs-"));
  const root = path.join(base, "project");
  const config = path.join(root, "tsconfig.json");
  const source = path.join(root, "app.ts");
  const originalConfig =
    '{"compilerOptions":{"target":"ES2022"},"files":["app.ts"]}';
  const originalSource = "export const value = 1;\n";
  const outside = path.join(base, "helper.d.ts");
  const originalOutside = "declare const helper: 1;\n";
  const missing = path.join(base, "candidate.d.ts");
  fs.mkdirSync(root);
  fs.writeFileSync(config, originalConfig);
  fs.writeFileSync(source, originalSource);
  fs.writeFileSync(outside, originalOutside);

  const environment = { GOFLAGS: "-tags=metro_original" };
  const key = (env: NodeJS.ProcessEnv = environment, runId?: string) =>
    computeProjectFingerprint({ projectRoot: root, environment: env, runId });
  const firstRun = prepareSnapshot(root);
  const cold = key(environment, firstRun);
  assert.match(cold, /^[a-f0-9]{64}$/);
  assert.equal(key(), cold);
  const project = resolveProjectView({ projectRoot: root });
  const observed = (file: string, contents: string) => ({
    file,
    evidence: {
      identity: pathIdentityKey(file),
      missing: false,
      state: {
        codec: "host" as const,
        hash: createHash("sha256").update(contents).digest("hex"),
      },
    },
  });
  createSnapshotRecorder(firstRun).recordMany({
    project,
    inputs: [
      observed(source, originalSource),
      observed(outside, originalOutside),
    ],
  });
  createSnapshotRecorder(firstRun).recordMany({
    project,
    inputs: [{ file: missing }],
    environmentInputs: environment,
  });

  const externalInputs = [missing, outside].sort();
  const pending = readSnapshotState(root);
  assert.ok(pending);
  assert.deepEqual(pending.files, externalInputs);
  assert.equal(pending.tainted, true);
  const tainted = key();
  assert.match(tainted, /^nonce:/);
  assert.notEqual(
    key(),
    tainted,
    "a tainted state cannot supply a reusable key",
  );

  const compactedRun = prepareSnapshot(root);
  const compacted = readSnapshotState(root);
  assert.ok(compacted);
  assert.deepEqual(compacted.files, externalInputs);
  assert.deepEqual(compacted.environment, ["GOFLAGS"]);
  assert.equal(compacted.tainted, false);
  const stable = key(environment, compactedRun);
  assert.match(stable, /^[a-f0-9]{64}$/);
  assert.notEqual(stable, cold);
  assert.equal(key(), stable);

  const assertChanged = (current: string) => {
    assert.match(current, /^[a-f0-9]{64}$/);
    assert.notEqual(current, stable);
  };
  fs.writeFileSync(
    path.join(base, "unread.d.ts"),
    "declare const unrelated: 1;\n",
  );
  assert.equal(key({ ...environment, UNREAD: "changed" }), stable);
  fs.writeFileSync(config, originalConfig.replace("ES2022", "ES2021"));
  assertChanged(key());
  fs.writeFileSync(config, originalConfig);
  assert.equal(key(), stable);
  fs.writeFileSync(outside, "declare const helper: 2;\n");
  assertChanged(key());
  fs.writeFileSync(outside, originalOutside);
  assert.equal(key(), stable);
  fs.writeFileSync(missing, "declare const candidate: 1;\n");
  assertChanged(key());
  fs.unlinkSync(missing);
  assertChanged(key({ GOFLAGS: "-tags=metro_changed" }));
  assert.equal(key(), stable);
}
