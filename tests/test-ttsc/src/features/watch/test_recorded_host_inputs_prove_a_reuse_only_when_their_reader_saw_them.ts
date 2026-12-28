import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { recordHostInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/recordHostInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the record of a host's inputs proves a reuse only when the reader
 * told what it saw at each of them.
 *
 * A watch compares the record with the disk. A file observed after the read, or
 * one two readers disagree about, could hide an edit between them.
 *
 * 1. Record a digest, a directory and a missing file as their reader reported
 *    them.
 * 2. Record a file without its digest, and one another reader saw differently: the
 *    file stays watched, and the record proves nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The returned proof and both filled records are compared whole.
 * @evidence contracts/testing.md#independent-expectations Digests are computed from the authored text, and the directory's from its documented preimage.
 * @evidence contracts/testing.md#distinguishing-cases Each unproven row differs from a proven one in a single report.
 * @evidence contracts/testing.md#execution-ownership The unit calls the recorder over three small files.
 */
export function test_recorded_host_inputs_prove_a_reuse_only_when_their_reader_saw_them(): void {
  const root = TestProject.tmpdir("ttsc-recorded-inputs-");
  const digest = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const file = path.join(root, "schema.json");
  const missing = path.join(root, "absent.json");
  fs.writeFileSync(file, "now");
  const now = `sha256:${digest("now")}`;
  const before = `sha256:${digest("before")}`;
  const ledger = new TestFailureLedger();
  for (const [label, held, hashes, complete, expected] of [
    ["nothing read", {}, undefined, true, {}],
    [
      "each kind of input",
      {},
      {
        [file]: digest("before"),
        [missing]: null,
        [root]: digest("ttsc:host-input:directory\0"),
      },
      true,
      { [file]: before, [missing]: "missing", [root]: "directory" },
    ],
    [
      "an equal report of another reader",
      { [file]: before },
      { [file]: digest("before") },
      true,
      { [file]: before },
    ],
    ["no digest", {}, { [file]: undefined }, false, { [file]: now }],
    [
      "another digest of another reader",
      { [file]: before },
      { [file]: digest("now") },
      false,
      { [file]: "moved" },
    ],
  ] as [
    string,
    Record<string, string>,
    Record<string, string | null | undefined> | undefined,
    boolean,
    Record<string, string>,
  ][])
    ledger.row(label, () => {
      const inputs = { ...held };
      const watched = { ...held };
      const hostInputHashes = Object.fromEntries(
        Object.entries(hashes ?? {}).filter(
          (entry): entry is [string, string | null] => entry[1] !== undefined,
        ),
      );
      assert.equal(
        recordHostInputs(
          inputs,
          hashes === undefined
            ? {}
            : { hostInputHashes, hostInputs: Object.keys(hashes) },
          watched,
        ),
        complete,
      );
      assert.deepEqual(inputs, expected);
      assert.deepEqual(watched, expected);
    });
  ledger.throwIfFailed("records of host inputs");
}
