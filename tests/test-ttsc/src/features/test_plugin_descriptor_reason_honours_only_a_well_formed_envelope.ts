import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readPluginDescriptorFailure } from "../../../../packages/ttsc/src/plugin/internal/readPluginDescriptorFailure";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies only a well-formed envelope tells why a descriptor failed and what
 * repairs it.
 *
 * The shim streams its stack past this process, so the one way a failed
 * evaluation hands the caller a reason it can act on is the envelope it writes
 * into the result file the parent already reads. That file is also where a
 * successful evaluation writes the descriptor itself, and a non-zero exit can
 * follow a completed write. So every shape other than the envelope has to read
 * as "no reason", or an ordinary descriptor becomes the error message and its
 * own inputs become files that repair a failure.
 *
 * The reason has a twin on the `@ttsc/lint` side,
 * `test_config_evaluator_reason_honours_only_a_well_formed_envelope`: the two
 * readers are separate copies in separate packages, so each carries its own
 * proof.
 *
 * 1. Point the reader at each shape the result file can hold.
 * 2. Assert only the envelope yields a trimmed reason, its absolute paths and its
 *    request for `ttsx`.
 * 3. Assert an absent file and every other shape yield nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual failure-envelope reader on private JSON files and a missing path, checking the reason, the listed files and the retry, or their absence.
 * @evidence contracts/testing.md#independent-expectations Each file has literal authored bytes and a separately written expected answer; absence, malformed JSON and successful descriptor objects cannot supply invented reasons.
 * @evidence contracts/testing.md#distinguishing-cases Root string envelopes differ from whitespace, nonstring fields, nested array records, scalar, null and partial-write inputs; a missing file also returns nothing. A list differs from a text and from entries that are relative or no text, and a retry differs from a value that only looks true.
 * @evidence contracts/testing.md#execution-ownership Executes only the authored reader and temporary filesystem IO in one source-unit process, with finally cleanup; no descriptor evaluator or native compiler runs.
 */
export const test_plugin_descriptor_reason_honours_only_a_well_formed_envelope =
  (): void => {
    const root = TestProject.tmpdir("ttsc-descriptor-reason-");
    const nothing = { inputs: [], reason: "", retryWithTtsx: false };
    const [a, b] = [path.join(root, "a.json"), path.join(root, "b.json")];
    const ledger = new TestFailureLedger();
    try {
      ledger.row("a shim that never wrote a result file", () =>
        assert.deepEqual(
          readPluginDescriptorFailure(path.join(root, "absent.json")),
          nothing,
        ),
      );

      for (const [name, content, expected] of [
        [
          "envelope",
          '{"__ttscLoaderError":"  the descriptor said why  "}',
          { ...nothing, reason: "the descriptor said why" },
        ],
        [
          "envelope with files",
          JSON.stringify({
            __ttscLoaderError: "why",
            __ttscRetryWithTtsx: true,
            inputs: [a, "relative.json", 1, null, b],
          }),
          { inputs: [a, b], reason: "why", retryWithTtsx: true },
        ],
        [
          "envelope with malformed members",
          JSON.stringify({
            __ttscLoaderError: "why",
            __ttscRetryWithTtsx: "true",
            inputs: a,
          }),
          { ...nothing, reason: "why" },
        ],
        ["blank envelope", '{"__ttscLoaderError":"   "}', nothing],
        [
          "non-string envelope",
          '{"__ttscLoaderError":{"message":"nested"}}',
          nothing,
        ],
        [
          "descriptor",
          JSON.stringify({
            __ttscRetryWithTtsx: true,
            descriptor: { name: "real" },
            inputs: [a],
          }),
          nothing,
        ],
        ["array", '[{"__ttscLoaderError":"not at the root"}]', nothing],
        ["scalar", '"__ttscLoaderError"', nothing],
        ["null", "null", nothing],
        ["half-written", '{"__ttscLoaderError":"cut off', nothing],
        ["empty", "", nothing],
      ] as const)
        ledger.row(name, () => {
          const location = path.join(root, "result.json");
          fs.writeFileSync(location, content, "utf8");
          assert.deepEqual(readPluginDescriptorFailure(location), expected);
        });
    } finally {
      fs.rmSync(root, { force: true, recursive: true });
    }
    ledger.throwIfFailed("The envelope of a failed descriptor was misread");
  };
