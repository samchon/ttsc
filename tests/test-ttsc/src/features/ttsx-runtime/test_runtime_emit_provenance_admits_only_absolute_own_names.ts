import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeEmitProvenance } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeEmitProvenance";

/**
 * Verifies emit provenance is a record of absolute outputs and their sources.
 *
 * 1. Admit an empty record, an output without a source and shared sources.
 * 2. Refuse every value that is no record, and every malformed entry.
 * 3. Add each malformed entry behind a valid one, and check it is still read.
 * 4. Leave a malformed name on the prototype and admit the record.
 *
 * @evidence contracts/testing.md#behavioral-verification The predicate itself answers for each decoded value. No reader stands between the case and the answer.
 * @evidence contracts/testing.md#independent-expectations A manifest names files by absolute native paths, and no file name holds a NUL. The expected answers follow from that rule and are written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases An array and null are objects to `typeof`. A relative or NUL name stands once as output and once as source. Behind a valid entry, a check of the first entry alone would pass. An inherited name belongs to no output.
 * @evidence contracts/testing.md#execution-ownership This unit owns the grammar in process. The units of the registry and of the build store own what each reader does with a refusal.
 */
export function test_runtime_emit_provenance_admits_only_absolute_own_names(): void {
  const root = path.resolve("provenance");
  const output = path.join(root, "main.js");
  const source = path.join(root, "main.ts");

  for (const record of [
    {},
    { [output]: [] },
    { [output]: [source], [output + ".map"]: [source, output] },
  ])
    assert.equal(RuntimeEmitProvenance.isRecord(record), true);

  for (const value of [undefined, null, "text", 1, [], [[source]]])
    assert.equal(RuntimeEmitProvenance.isRecord(value), false);

  const malformed: [string, Record<string, unknown>][] = [
    ["a relative output", { "main.js": [source] }],
    ["a NUL in an output", { [output + "\0"]: [source] }],
    ["sources that are text", { [output]: source }],
    ["sources that are missing", { [output]: null }],
    ["a source that is no text", { [output]: [source, 1] }],
    ["a relative source", { [output]: [source, "main.ts"] }],
    ["a NUL in a source", { [output]: [source, source + "\0"] }],
  ];
  const valid = { [path.join(root, "first.js")]: [source] };
  for (const [name, entry] of malformed) {
    assert.equal(RuntimeEmitProvenance.isRecord(entry), false, name);
    assert.equal(
      RuntimeEmitProvenance.isRecord({ ...valid, ...entry }),
      false,
      `${name} behind a valid entry`,
    );
  }

  const inherited = Object.assign(Object.create({ "main.js": 1 }), valid);
  assert.equal(RuntimeEmitProvenance.isRecord(inherited), true);
}
