import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";
import { runNativeCheckWithObservations } from "../../../../../packages/ttsc/src/compiler/internal/runNativeCheckWithObservations";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a usable graph cannot hide a lost proof (#3305). Another phase can
 * report the same path without having seen the earlier host's input.
 *
 * 1. Decode malformed proof maps beside valid predicates and source output.
 * 2. Deliver each through the check and emit channels with complete reads.
 * 3. Compare matching and conflicting legacy projections within one phase.
 *
 * @evidence contracts/testing.md#behavioral-verification The transform decoder receives JSON. Each native verb writes the private report the launcher requested and returns a successful result.
 * @evidence contracts/testing.md#independent-expectations The driver pairs a read hash or directory digest with its realpath and represents a negative lookup by paired nulls. Lost or contradictory data cannot prove a build.
 * @evidence contracts/testing.md#distinguishing-cases Absent and empty maps, invalid containers, entries and reserved names distinguish lost proof from omission. The runtime host unit checks reuse across phases.
 * @evidence contracts/testing.md#execution-ownership This unit owns the temporary reports and answers native commands in process.
 */
export function test_native_graph_proof_loss_survives_decoding(): void {
  const root = TestProject.tmpdir("ttsc-graph-report-");
  const file = path.join(root, "main.ts");
  const missing = path.join(root, "absent");
  const text = "export {};";
  const hash = (value: string) =>
    crypto.createHash("sha256").update(value).digest("hex");
  const answers = {
    [file]: {
      readFile: { ok: true, hash: hash(text) },
      realpath: { ok: true, path: file },
    },
    [root]: {
      directoryExists: true,
      fileExists: false,
      realpath: { ok: true, path: root },
    },
    [missing]: { fileExists: false },
  };
  const graph = { edges: { [file]: [] }, inputObservations: answers };
  const typescript = { [file]: text };
  const transform = (changes: object) =>
    parseNativeTransformOutput(
      JSON.stringify({ typescript, graph: { ...graph, ...changes } }),
      "",
    );
  const broken = [
    { inputProofFailures: { "": "unobserved" } },
    { inputProofFailures: { [file]: "NOT SAFE" } },
    { inputProofFailures: { [file]: "a".repeat(65) } },
    { inputProofFailures: { [file]: 1 } },
    { inputProofFailures: null },
    { inputProofFailures: [] },
    { inputObservations: [] },
    { inputObservations: null },
    { inputHashes: { [file]: "short" } },
    { inputRealpaths: { [file]: "relative" } },
  ];
  for (const changes of broken) {
    const decoded = transform(changes);
    assert.equal(
      decoded.observationsComplete,
      false,
      "a malformed graph failure admitted reuse",
    );
    assert.deepEqual(decoded.typescript, typescript);
    assert.deepEqual(decoded.graph?.edges, graph.edges);
  }
  const valid = { ["__proto__"]: "unobserved", [file]: "a".repeat(64) };
  const mixed = transform({ inputProofFailures: { ...valid, bad: 42 } });
  assert.deepEqual(mixed.graph?.inputProofFailures, valid);
  assert.equal(mixed.observationsComplete, false);
  assert.equal(
    transform({ inputProofFailures: {} }).observationsComplete,
    undefined,
  );
  for (const unusable of [null, { inputProofFailures: valid }]) {
    const decoded = parseNativeTransformOutput(
      JSON.stringify({ typescript, graph: unusable }),
      "",
    );
    assert.equal(decoded.graph, undefined);
    assert.equal(decoded.observationsComplete, false);
    assert.deepEqual(decoded.typescript, typescript);
  }

  const hashes = {
    [file]: hash(text),
    [root]: hash("ttsc:host-input:directory\0"),
    [missing]: null,
  };
  const realpaths = { [file]: file, [root]: root, [missing]: null };
  const projected = { inputHashes: hashes, inputRealpaths: realpaths };
  for (const verb of ["check", "build"]) {
    const ask = (changes: object) => {
      const result = runNativeCheckWithObservations(
        { capabilities: { checkObservations: true, emitObservations: true } },
        ([flag]) => {
          fs.writeFileSync(
            flag!.slice(flag!.indexOf("=") + 1),
            JSON.stringify({
              hostInputs: [],
              hostInputHashes: {},
              hostInputRealpaths: {},
              compilerObservationsComplete: true,
              compilerObservations: answers,
              graph: { ...graph, ...changes },
            }),
          );
          return {
            diagnostics: [],
            processCompletedNormally: true,
            status: 0,
            stdout: "done",
            stderr: "",
          };
        },
        verb,
        root,
      );
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "done");
      assert.deepEqual(result.graph?.edges, graph.edges);
      return result.observationsComplete;
    };
    assert.equal(ask({}), undefined);
    assert.equal(ask(projected), undefined);
    for (const changes of [
      ...broken,
      { inputHashes: hashes },
      { inputRealpaths: realpaths },
      { ...projected, inputRealpaths: { [file]: file } },
      { ...projected, inputObservations: { [root]: answers[root] } },
      { ...projected, inputHashes: { ...hashes, [file]: hash("older") } },
      { ...projected, inputHashes: { ...hashes, [root]: hash(text) } },
      { ...projected, inputRealpaths: { ...realpaths, [missing]: root } },
      { ...projected, inputRealpaths: { ...realpaths, [file]: missing } },
    ])
      assert.equal(ask(changes), false, JSON.stringify(changes));
  }
}
