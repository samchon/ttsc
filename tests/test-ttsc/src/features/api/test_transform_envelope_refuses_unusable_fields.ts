import assert from "node:assert/strict";
import path from "node:path";

import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";
import { NativeTransformEnvelopeFixture } from "../../internal/NativeTransformEnvelopeFixture";

/**
 * Verifies the transform envelope decoder fails on the fields it may not
 * repair.
 *
 * Output without source text would publish garbage. A garbled completeness
 * marker, host failure report or resident difference would claim more than the
 * producer proved, such as a partial answer read as a whole one.
 *
 * 1. Decode envelopes without a file-to-text record and require its error.
 * 2. Decode a malformed marker, failure report and difference; require theirs.
 * 3. Decode text that is not JSON and require the captured error text.
 * 4. Decode the zero-file record and empty source text as valid controls.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls parseNativeTransformOutput on every malformed envelope and requires the exact message of the field that failed.
 * @evidence contracts/testing.md#independent-expectations The wire protocol requires a record of file names to text, an explicit false marker, absolute paths with one reason, and a difference with a base; the authored values violate one rule each.
 * @evidence contracts/testing.md#distinguishing-cases Missing, array and non-string sources differ from the accepted empty record and empty text. Each strict field has several malformed shapes, and the three sources of a JSON error (stderr, stdout, neither) are separate rows.
 * @evidence contracts/testing.md#execution-ownership A unit over in-memory text; it starts no compiler, producer or product host. Malformed members that are dropped belong to test_transform_envelope_keeps_well_formed_members.
 */
export function test_transform_envelope_refuses_unusable_fields(): void {
  const failures: Error[] = [];
  const check = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const file = path.resolve("input.json");
  const source =
    "ttsc: native transform host did not return a TypeScript source map";
  const completeness = "ttsc: invalid native observation-completeness marker";
  const record = "ttsc: invalid native host-observation failure record";
  const entry = "ttsc: invalid native host-observation failure entry";
  const difference = "ttsc: invalid resident transform difference";
  const field = (name: string, message: string, values: readonly unknown[]) =>
    values.map(
      (value) => [{ typescript: {}, [name]: value }, message] as const,
    );
  for (const [envelope, message] of [
    [NativeTransformEnvelopeFixture.missingSource, source],
    [NativeTransformEnvelopeFixture.arraySource, source],
    [{ typescript: [] }, source],
    ...[42, null, {}, [], true].map(
      (value) => [{ typescript: { "src/main.ts": value } }, source] as const,
    ),
    ...[null, [], 42, "text"].map((value) => [value, source] as const),
    ...field("observationsComplete", completeness, [true, null, "false", 0]),
    ...field("hostInputProofFailures", record, [null, [], "text"]),
    ...field("hostInputProofFailures", entry, [
      { "relative.json": "observation-unavailable" },
      { [file]: "unknown-reason" },
    ]),
    ...field("delta", difference, [
      null,
      "base",
      {},
      { base: 1 },
      { base: "held", same: "a.ts" },
      { base: "held", same: [1] },
      { base: "held", removed: null },
      { base: "held", removed: { typescript: "a.ts" } },
    ]),
  ] as const)
    check(JSON.stringify(envelope), () => {
      assert.throws(
        () => parseNativeTransformOutput(JSON.stringify(envelope), "stderr"),
        { message },
      );
    });
  for (const [stdout, stderr, message] of [
    ["{", " native failure \n", "native failure"],
    [" not json \n", "", "not json"],
    ["", "", "ttsc: native transform host returned no output"],
  ] as const)
    check(`unparsable output reports ${message}`, () => {
      assert.throws(() => parseNativeTransformOutput(stdout, stderr), {
        message,
      });
    });
  for (const typescript of [{}, { "src/main.ts": "" }])
    check(`source record ${JSON.stringify(typescript)} is valid`, () => {
      assert.deepEqual(
        parseNativeTransformOutput(JSON.stringify({ typescript }), "")
          .typescript,
        typescript,
      );
    });
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "Unusable envelope fields were accepted",
    );
}
