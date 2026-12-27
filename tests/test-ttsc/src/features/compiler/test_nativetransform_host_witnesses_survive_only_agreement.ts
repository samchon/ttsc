import assert from "node:assert/strict";
import path from "node:path";

import { mergeHostInputs } from "../../../../../packages/ttsc/src/compiler/internal/mergeHostInputs";
import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that aliases cannot hide a changed transform input (#3461).
 *
 * 1. Supply contradictory hashes or targets under two or three spellings.
 * 2. Require the declaration and independent evidence to survive the join.
 * 3. Check agreeing reports, including missing files, in later responses.
 *
 * @evidence contracts/testing.md#behavioral-verification Decodes the wire envelope and joins its inputs with an earlier stage that agrees with one spelling.
 * @evidence contracts/testing.md#independent-expectations One file cannot have two hashes or targets at one time. Dot segments name the same path and null records absence.
 * @evidence contracts/testing.md#distinguishing-cases Both orders, a return to the first value and an attempted exemption distinguish conflict from absence. Agreement, unrelated inputs and a clean next reply retain their proof.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit uses authored JSON and the in-memory join without starting a host or reading a file.
 */
export function test_nativetransform_host_witnesses_survive_only_agreement(): void {
  const first = path.resolve("input");
  const second = path.resolve("other");
  const root = path.dirname(first);
  const dot = `${root}/./input`;
  const third = `${root}/././input`;
  const hash = "a".repeat(64);
  const target = path.resolve("target");
  const stage = {
    hostInputs: [first, second],
    hostInputHashes: { [first]: hash, [second]: null },
    hostInputRealpaths: { [first]: target, [second]: null },
  };
  const decode = (record: object) =>
    parseNativeTransformOutput(
      JSON.stringify({ typescript: {}, ...stage, ...record }),
      "",
    );
  const ledger = new TestFailureLedger();
  for (const [field, a, b] of [
    ["hostInputHashes", hash, "b".repeat(64)],
    ["hostInputRealpaths", target, path.resolve("another")],
  ] as const) {
    for (const [row, values] of [
      ["change", { [first]: a, [dot]: b }],
      ["reverse", { [dot]: b, [first]: a }],
      ["repeated", { [first]: a, [dot]: b, [third]: a }],
      ["appeared", { [dot]: null, [first]: a }],
      ["vanished", { [first]: a, [dot]: null }],
    ] as const)
      ledger.row(`${field} ${row}`, () => {
        const result = decode({
          [field]: { ...values, [second]: null },
          hostInputProofFailures: {
            [third]: "observation-unavailable",
            [second]: "observation-unavailable",
          },
        });
        assert.deepEqual(result[field], { [second]: null });
        assert.deepEqual(result.hostInputs, stage.hostInputs);
        assert.equal(result.observationsComplete, false);
        assert.deepEqual(Object.entries(result.hostInputProofFailures!), [
          [second, "observation-unavailable"],
        ]);
        const joined = mergeHostInputs(stage, result, "neither");
        assert.deepEqual(joined[field], { [second]: null });
        const other =
          field === "hostInputHashes"
            ? "hostInputRealpaths"
            : "hostInputHashes";
        assert.deepEqual(joined[other], stage[other]);
      });
  }
  ledger.row("no surviving proof or exemption", () => {
    const result = decode({
      hostInputs: [first],
      hostInputHashes: { [first]: hash, [dot]: null },
      hostInputRealpaths: { [first]: null, [dot]: target },
      hostInputProofFailures: { [third]: "observation-unavailable" },
    });
    assert.deepEqual(result, {
      typescript: {},
      diagnostics: [],
      hostInputs: [first],
      observationsComplete: false,
    });
  });
  ledger.row("agreement after conflict", () => {
    const missing = `${root}/./other`;
    assert.deepEqual(
      decode({
        hostInputHashes: {
          ...stage.hostInputHashes,
          [dot]: hash,
          [missing]: null,
        },
        hostInputRealpaths: {
          ...stage.hostInputRealpaths,
          [dot]: `${root}/./target`,
          [missing]: null,
        },
      }),
      { ...stage, typescript: {}, diagnostics: [] },
    );
  });
  ledger.throwIfFailed("conflicting transform observations survived");
}
