import assert from "node:assert/strict";
import type { ITtscCompilerTransformation } from "ttsc";

import { graphInputObservationCompatible } from "../../../../../packages/unplugin/src/core/transform/envelope/graphInputObservationCompatible";
import { mergeGraphInputObservations } from "../../../../../packages/unplugin/src/core/transform/envelope/mergeGraphInputObservations";
import { normalizeGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/normalizeGraphInputObservation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Observation = ITtscCompilerTransformation.IInputObservation;

/**
 * Verifies two observations of one input are joined when they agree, and
 * refused when they contradict each other.
 *
 * The compiler asks about a file in several ways and reports each answer. A
 * contradiction means that the file changed while it was compiled, and a merge
 * that keeps the last answer would hide it.
 *
 * 1. Join observations that answer different questions, and assert the operands
 *    stay as they were.
 * 2. Join each kind of answer with an equal one and with another one.
 * 3. Join answers to different questions that cannot both be true, and empty ones
 *    that say nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification normalizeGraphInputObservation reads each operand as it arrives from the compiler, and mergeGraphInputObservations joins them.
 * @evidence contracts/testing.md#independent-expectations Each pair is written with its answer. A file is no directory, a missing entry is no file, and an empty listing or a failed read excludes nothing.
 * @evidence contracts/testing.md#distinguishing-cases Each of the seven kinds of answer with an equal and a different value, other property order against other list order, and contradictions across two kinds.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files. The projection of an observation is owned by test_a_legacy_proof_says_no_more_than_the_observation.
 */
export function test_graph_observations_merge_only_when_they_agree(): void {
  const ledger = new TestFailureLedger();
  const hash = "0".repeat(64);
  const otherHash = "1".repeat(64);
  ledger.row("answers to different questions", () => {
    const left = { fileExists: true, directoryExists: false, stat: "file" };
    const right = {
      readFile: { ok: true, hash },
      realpath: { ok: true, path: "/physical/input.ts" },
    };
    const operands = [normalize(left), normalize(right)] as const;
    const merged = mergeGraphInputObservations(...operands);
    assert.deepEqual(merged, { ...left, ...right });
    assert.equal(graphInputObservationCompatible(merged!), true);
    assert.deepEqual(operands, [left, right], "the operands stay");
  });

  const native = {
    digest: hash,
    identityStable: true,
    kind: "file",
    realpath: "/physical/config.json",
    scope: "cache",
    version: 1,
  } as const;
  for (const [name, first, different] of [
    ["fileExists", { fileExists: true }, { fileExists: false }],
    ["directoryExists", { directoryExists: true }, { directoryExists: false }],
    ["stat", { stat: "file" }, { stat: "directory" }],
    [
      "readFile",
      { readFile: { ok: true, hash } },
      { readFile: { ok: true, hash: otherHash } },
    ],
    [
      "realpath",
      { realpath: { ok: true, path: "/physical/a" } },
      { realpath: { ok: true, path: "/physical/b" } },
    ],
    [
      "accessibleEntries",
      {
        accessibleEntries: {
          directories: ["z", "a"],
          files: ["last", "first"],
        },
      },
      {
        accessibleEntries: {
          directories: ["a", "z"],
          files: ["last", "first"],
        },
      },
    ],
    [
      "nativePredicates",
      { nativePredicates: [native] },
      { nativePredicates: [{ ...native, digest: otherHash }] },
    ],
  ] as [string, Observation, Observation][]) {
    ledger.row(`${name}: an equal answer`, () => {
      const operand = normalize(first);
      assert.deepEqual(
        mergeGraphInputObservations(operand, normalize(first)),
        operand,
      );
      assert.deepEqual(operand, normalize(first), "the operand stays");
    });
    ledger.row(`${name}: another answer`, () =>
      assert.equal(
        mergeGraphInputObservations(normalize(first), normalize(different)),
        undefined,
      ),
    );
  }
  ledger.row("a native answer for another scope", () =>
    assert.equal(
      mergeGraphInputObservations(
        normalize({ nativePredicates: [native] }),
        normalize({ nativePredicates: [{ ...native, scope: "watch" }] }),
      )!.nativePredicates!.length,
      2,
    ),
  );
  ledger.row("another content for another scope", () =>
    assert.equal(
      mergeGraphInputObservations(
        normalize({ nativePredicates: [native] }),
        normalize({
          nativePredicates: [{ ...native, digest: otherHash, scope: "watch" }],
        }),
      ),
      undefined,
    ),
  );
  ledger.row("another order of properties", () =>
    assert.deepEqual(
      mergeGraphInputObservations(
        normalize({ readFile: { ok: true, hash } }),
        normalize({ readFile: { hash, ok: true } }),
      ),
      { readFile: { hash, ok: true } },
    ),
  );

  for (const [name, first, second] of [
    [
      "a file that is a directory",
      { fileExists: true },
      { directoryExists: true },
    ],
    [
      "a directory with content",
      { readFile: { ok: true, hash } },
      { stat: "directory" },
    ],
    ["a missing file", { stat: "missing" }, { fileExists: true }],
    [
      "a file with children",
      { accessibleEntries: { directories: ["child"], files: [] } },
      { fileExists: true },
    ],
  ] as [string, Observation, Observation][])
    ledger.row(name, () => {
      assert.equal(
        mergeGraphInputObservations(normalize(first), normalize(second)),
        undefined,
      );
      assert.equal(
        graphInputObservationCompatible({ ...first, ...second }),
        false,
      );
    });
  ledger.row("answers that say nothing", () => {
    const listing = { accessibleEntries: { directories: [], files: [] } };
    const read = { readFile: { ok: false as const } };
    assert.equal(
      graphInputObservationCompatible({ ...listing, ...read }),
      true,
    );
    assert.deepEqual(
      mergeGraphInputObservations(normalize(listing), normalize(read)),
      { ...listing, ...read },
    );
  });
  ledger.throwIfFailed("the merge of two observations");
}

/** Read an observation the way it arrives from the compiler. */
const normalize = (value: unknown): Observation => {
  const observation = normalizeGraphInputObservation(value, "linux");
  assert.ok(observation, "the observation is a supported one");
  return observation;
};
