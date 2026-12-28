import assert from "node:assert/strict";

import { normalizeGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/normalizeGraphInputObservation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an observation of a producer is refused as a whole when one member
 * breaks the schema or contradicts another.
 *
 * An observation says why a file need not be read again. Half of a broken one
 * would say it for a fact that nobody saw.
 *
 * 1. Normalize one valid value of every member and require the same value.
 * 2. Break each member alone beside a valid `fileExists` and require a refusal.
 * 3. Join valid members that cannot hold for one path and require a refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The normalizer that every graph passes runs on authored JSON values.
 * @evidence contracts/testing.md#independent-expectations The published type of an observation fixes each valid value. A path is a file, a directory or missing, which fixes each contradiction.
 * @evidence contracts/testing.md#distinguishing-cases Every member has a valid value and a broken one, and a broken one always stands beside a valid member that alone would be accepted.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored values for a POSIX producer, on every system.
 */
export function test_graph_input_observation_refuses_each_malformed_member(): void {
  const ledger = new TestFailureLedger();
  const digest = "a".repeat(64);
  const native = {
    version: 1,
    kind: "file",
    digest,
    identityStable: true,
    realpath: "/a",
    scope: "watch",
  };
  for (const valid of [
    { nativePredicates: [native] },
    { accessibleEntries: { directories: ["d"], files: ["f"] } },
    { directoryLinks: ["d"] },
    { fileExists: false },
    { directoryExists: true },
    { stat: "missing" },
    { readFile: { ok: false } },
    { readFile: { ok: true, hash: digest } },
    { readFile: { ok: true, hash: digest, manifestProjection: "{}" } },
    { realpath: { ok: false } },
    { realpath: { ok: true, path: "/a" } },
  ])
    ledger.row(`valid ${JSON.stringify(valid)}`, () =>
      assert.deepEqual(normalizeGraphInputObservation(valid, "linux"), valid),
    );
  for (const broken of [
    { nativePredicates: [] },
    { nativePredicates: "file" },
    { nativePredicates: [5] },
    { nativePredicates: [[]] },
    { nativePredicates: [native, native] },
    { nativePredicates: [{ ...native, realpath: "a" }] },
    { accessibleEntries: [] },
    { accessibleEntries: { directories: ["d"] } },
    { accessibleEntries: { directories: "d", files: [] } },
    { directoryLinks: "d" },
    { directoryLinks: [""] },
    { directoryExists: 1 },
    { stat: "socket" },
    { readFile: [] },
    { readFile: { ok: true, hash: "short" } },
    { readFile: { ok: false, hash: digest } },
    { realpath: [] },
    { realpath: { ok: true, path: "a" } },
    { realpath: { path: "/a" } },
  ])
    ledger.row(`broken ${JSON.stringify(broken)}`, () =>
      assert.equal(
        normalizeGraphInputObservation(
          { fileExists: true, ...broken },
          "linux",
        ),
        undefined,
      ),
    );
  ledger.row("broken fileExists", () =>
    assert.equal(
      normalizeGraphInputObservation({ stat: "file", fileExists: 1 }, "linux"),
      undefined,
    ),
  );
  const read = { ok: true, hash: digest };
  const listing = { directories: [], files: ["f"] };
  for (const impossible of [
    { directoryExists: true, fileExists: true },
    { fileExists: true, stat: "directory" },
    { directoryExists: false, stat: "directory" },
    { fileExists: false, stat: "file" },
    { directoryExists: true, stat: "file" },
    { fileExists: true, stat: "missing" },
    { directoryExists: true, stat: "missing" },
    { fileExists: false, readFile: read },
    { readFile: read, stat: "directory" },
    { accessibleEntries: listing, fileExists: true },
    { accessibleEntries: listing, stat: "missing" },
    { accessibleEntries: listing, directoryLinks: ["d"] },
  ])
    ledger.row(`impossible ${JSON.stringify(impossible)}`, () =>
      assert.equal(
        normalizeGraphInputObservation(impossible, "linux"),
        undefined,
      ),
    );
  ledger.throwIfFailed("an observation was judged wrongly");
}
