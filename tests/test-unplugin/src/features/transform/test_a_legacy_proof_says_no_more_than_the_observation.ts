import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { ITtscCompilerTransformation } from "ttsc";

import { graphInputObservationCompatible } from "../../../../../packages/unplugin/src/core/transform/envelope/graphInputObservationCompatible";
import { legacyProjectionOfGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/legacyProjectionOfGraphInputObservation";
import { normalizeGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/normalizeGraphInputObservation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Observation = ITtscCompilerTransformation.IInputObservation;

/**
 * Verifies the older form of a proof, a content and an address, claims nothing
 * that the observation behind it leaves open.
 *
 * The older form knows only a hash or none. An observation that it cannot
 * express has to say why, because a guessed hash would prove a state nobody
 * saw.
 *
 * 1. Project observations that give a content or an absence.
 * 2. Project observations that lack the content, the address or the kind, and
 *    assert the reason.
 *
 * @evidence contracts/testing.md#behavioral-verification legacyProjectionOfGraphInputObservation answers for observations that were read by the normalizer of the protocol.
 * @evidence contracts/testing.md#independent-expectations The hash of a directory is the SHA-256 of the marker that the protocol documents. Each other answer is written beside its observation.
 * @evidence contracts/testing.md#distinguishing-cases A missing entry, a refused predicate and a failed read, a file and a directory with and without an address, and observations of a listing or an address alone.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files.
 */
export function test_a_legacy_proof_says_no_more_than_the_observation(): void {
  const hash = "0".repeat(64);
  const directory = createHash("sha256")
    .update("ttsc:host-input:directory\0")
    .digest("hex");
  const ledger = new TestFailureLedger();
  for (const [name, observation, expected] of [
    ["a missing entry", { stat: "missing" }, { hash: null, realpath: null }],
    ["no file", { fileExists: false }, { hash: null, realpath: null }],
    [
      "a failed read",
      { readFile: { ok: false } },
      { hash: null, realpath: null },
    ],
    [
      "a read file",
      {
        fileExists: true,
        readFile: { ok: true, hash },
        realpath: { ok: true, path: "/physical/input.ts" },
      },
      { hash, realpath: "/physical/input.ts" },
    ],
    [
      "a directory",
      { stat: "directory", realpath: { ok: true, path: "/physical/types" } },
      { hash: directory, realpath: "/physical/types" },
    ],
    [
      "a read file without an address",
      { readFile: { ok: true, hash }, realpath: { ok: false } },
      { failure: "realpath-unavailable" },
    ],
    [
      "a directory without an address",
      { directoryExists: true },
      { failure: "realpath-unavailable" },
    ],
    [
      "a file without content",
      { fileExists: true, readFile: { ok: false } },
      { failure: "content-unavailable" },
    ],
    [
      "an empty listing alone",
      { accessibleEntries: { directories: [], files: [] } },
      { failure: "unsupported-input-kind" },
    ],
    [
      "an address alone",
      { realpath: { ok: true, path: "/physical/input.ts" } },
      { failure: "unsupported-input-kind" },
    ],
  ] as [string, Observation, object][])
    ledger.row(name, () => {
      const normalized = normalizeGraphInputObservation(observation, "linux");
      assert.ok(normalized, "the observation is a supported one");
      assert.equal(graphInputObservationCompatible(normalized), true);
      assert.deepEqual(
        legacyProjectionOfGraphInputObservation(normalized),
        expected,
      );
    });
  ledger.throwIfFailed("the older form of a proof");
}
