import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { captureWatchInputBaselines } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaselines";
import { watchInputEvidenceMatchesBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { watchInputEvidenceMatchesDisk } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesDisk";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that only typed reads can prove file bytes equal to the directory
 * marker. A borrowed read must never certify the wrong kind (#3343).
 *
 * 1. Capture a directory as both a host and a legacy compiler input.
 * 2. Replace it with marker bytes, checking disk, baseline and graph replay.
 * 3. Preserve the compiler's explicit read and refuse it after restoration.
 *
 * @evidence contracts/testing.md#behavioral-verification Production watch, external capture and generation validators inspect one changing candidate.
 * @evidence contracts/testing.md#independent-expectations The authored marker and unchanged physical name deliberately agree. The native kind and the typed read determine the required results.
 * @evidence contracts/testing.md#distinguishing-cases Legacy directory and typed read proofs share a digest. The check offers a lending text hash and a file with a byte order mark.
 * @evidence contracts/testing.md#execution-ownership The test-unplugin unit builds an in-memory generation around a temporary path and starts no host.
 */
export function test_host_input_directory_kind(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ "tsconfig.json": "{}" }),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const input = path.join(root, "candidate");
  const marker = "ttsc:host-input:directory\0";
  const hash = createHash("sha256").update(marker).digest("hex");
  const observation = {
    readFile: { ok: true, hash },
    realpath: { ok: true, path: input },
  } as const;
  const cached = (typed: boolean): TtscCachedProjectTransform => ({
    authority: GenerationAuthority.INCOMPLETE,
    projectRoot: root,
    tsconfig,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    result: {
      type: "success",
      typescript: {},
      graph: {
        edges: { candidate: [] },
        globals: [],
        configs: [],
        inputHashes: { candidate: hash },
        inputRealpaths: { candidate: input },
        ...(typed ? { inputObservations: { candidate: observation } } : {}),
      },
    },
  });
  fs.mkdirSync(input);
  const baseline = () => captureWatchInputBaselines([input]).get(input)!;
  const initial = baseline();
  const identity = initial.identity;
  const host = {
    identity,
    missing: false,
    state: { codec: "host", hash },
  } as const;
  const graph = {
    identity,
    missing: false,
    state: { codec: "graph", hash, realpath: input },
  } as const;
  const typed = {
    identity,
    missing: false,
    state: { codec: "predicates", observation },
  } as const;
  const initialLedger = new TestFailureLedger();
  for (const evidence of [host, graph]) {
    initialLedger.row(`initial ${evidence.state.codec}`, () => {
      assert.equal(watchInputEvidenceMatchesDisk(input, evidence), true);
      assert.equal(watchInputEvidenceMatchesBaseline(evidence, initial), true);
    });
  }
  initialLedger.throwIfFailed("initial directory evidence rows failed");
  assert.deepEqual(compilerGraphInputProofFailures(cached(false)).entries, []);
  const directory = captureExternalInputSnapshot(
    cached(false),
    [input],
    undefined,
  );
  assert.equal(directory.complete, true);
  fs.rmdirSync(input);
  fs.writeFileSync(input, marker);
  assert.equal(
    watchInputEvidenceMatchesDisk(input, host),
    false,
    "a marker file proved a watched directory",
  );
  assert.equal(directory.textHashes.has(input), false);
  const file = baseline();
  assert.equal(watchInputEvidenceMatchesBaseline(host, file), false);
  const fileState = {
    ...host,
    state: { codec: "host", hash: hostInputStateHash(input)! },
  } as const;
  assert.equal(watchInputEvidenceMatchesBaseline(fileState, file), true);
  const prefixLedger = new TestFailureLedger();
  for (const prefix of ["", "\ufeff"]) {
    prefixLedger.row(`prefix ${JSON.stringify(prefix)}`, () => {
      fs.writeFileSync(input, prefix + marker);
      const current = baseline();
      assert.equal(watchInputEvidenceMatchesDisk(input, graph), false);
      assert.equal(watchInputEvidenceMatchesBaseline(graph, current), false);
      assert.equal(watchInputEvidenceMatchesDisk(input, typed), true);
      assert.equal(watchInputEvidenceMatchesBaseline(typed, current), true);
      const failures = compilerGraphInputProofFailures(cached(false), () => ({
        hash,
        codec: "text",
        lends: true,
      }));
      assert.deepEqual(failures.entries, [
        { domain: "graph", kind: "content-changed", path: input },
      ]);
      assert.deepEqual(
        compilerGraphInputProofFailures(cached(true)).entries,
        [],
      );
      const captured = captureExternalInputSnapshot(
        cached(true),
        [input],
        undefined,
      );
      assert.equal(captured.complete, true);
      assert.equal(captured.textHashes.get(input), hash);
    });
  }
  prefixLedger.throwIfFailed("marker prefix evidence rows failed");
  fs.unlinkSync(input);
  fs.mkdirSync(input);
  assert.equal(watchInputEvidenceMatchesDisk(input, fileState), false);
  assert.equal(watchInputEvidenceMatchesDisk(input, typed), false);
  assert.equal(watchInputEvidenceMatchesDisk(input, graph), true);
  const record = path.join(root, "project.json");
  const recordLedger = new TestFailureLedger();
  for (const evidence of [host, graph, typed]) {
    recordLedger.row(`record ${evidence.state.codec}`, () => {
      const value = {
        inputs: { [input]: evidence },
        membership: null,
        root,
        signal: 0,
        tsconfig,
      };
      fs.writeFileSync(record, JSON.stringify(value));
      assert.equal(
        readProjectRecordFile(record) !== undefined,
        evidence === typed,
      );
      writeProjectRecordFile(record, value);
      assert.deepEqual(readProjectRecordFile(record), value);
    });
  }
  recordLedger.throwIfFailed("directory kind record rows failed");
}
