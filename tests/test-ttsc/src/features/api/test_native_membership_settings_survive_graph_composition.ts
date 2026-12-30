import assert from "node:assert/strict";

import { mergeCheckGraphs } from "../../../../../packages/ttsc/src/compiler/internal/build/appendBuildOutput";
import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";

/**
 * Verifies native root settings survive decoding and contradictory phases fail
 * proof.
 *
 * 1. Decode a metadata-only graph with native suffixes and null outputs.
 * 2. Reject malformed suffix/directory reports rather than silently losing them.
 * 3. Contrast matching and conflicting check-phase settings.
 *
 * @evidence contracts/testing.md#behavioral-verification The real native decoder preserves membership without edges; real check composition retains matching settings and records conflicting-check-membership-policy for contradictory reports.
 * @evidence contracts/testing.md#independent-expectations Authored suffixes, null outputs and literal failure reasons define expected transport and refusal independently of native compiler output.
 * @evidence contracts/testing.md#distinguishing-cases Metadata-only reports, absent/malformed fields, empty or invalid suffixes, relative paths, equal phase reports, conflicting extensions and an own __proto__ edge distinguish valid settings from unavailable, contradictory or lost proof.
 * @evidence contracts/testing.md#execution-ownership The API unit runner discovers this direct in-memory decoder/combiner test; no process or fixture installation is needed.
 */
export function test_native_membership_settings_survive_graph_composition(): void {
  const membership = {
    inputExtensions: [".ts", ".sql"],
    outDir: null,
    declarationDir: null,
  };
  const decode = (report: unknown) =>
    parseNativeTransformOutput(
      JSON.stringify({ typescript: {}, graph: { membership: report } }),
      "",
    );
  assert.deepEqual(decode(membership).graph?.membership, membership);
  for (const report of [
    null,
    {},
    { ...membership, inputExtensions: [] },
    { ...membership, inputExtensions: ["."] },
    { ...membership, inputExtensions: ["sql"] },
    { ...membership, inputExtensions: [".a/b"] },
    { ...membership, outDir: "relative" },
  ])
    assert.throws(
      () => decode(report),
      /invalid native compiler membership policy/,
    );
  const left = {
    edges: Object.fromEntries([
      ["main.ts", []],
      ["__proto__", []],
    ]),
    globals: [],
    configs: [],
    membership,
  };
  assert.deepEqual(mergeCheckGraphs(left, left)?.membership, membership);
  const conflict = mergeCheckGraphs(left, {
    ...left,
    membership: { ...membership, inputExtensions: [".ts"] },
  });
  assert.equal(conflict?.membership, undefined);
  assert.equal(Object.hasOwn(conflict!.inputProofFailures!, "__proto__"), true);
  assert.equal(
    conflict?.inputProofFailures?.["__proto__"],
    "conflicting-check-membership-policy",
  );
  assert.equal(
    conflict?.inputProofFailures?.["main.ts"],
    "conflicting-check-membership-policy",
  );
}
