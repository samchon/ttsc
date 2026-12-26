import assert from "node:assert/strict";

import { ResidentTransformLineage } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformLineage";
import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";

/**
 * Verifies that only intact dependency reports can narrow the graph inputs of a
 * whole transform or a resident difference (#3237).
 *
 * 1. Decode malformed lists alongside a usable dependency and an alias.
 * 2. Join a filtered replacement to a complete base with an inherited claim.
 * 3. Renew the claim without its list and then send a whole answer.
 * 4. Distinguish an empty replacement, omission and invalid removals.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the wire decoder and the resident hold and join operations on successive answers.
 * @evidence contracts/testing.md#independent-expectations Dropping any dependency invalidates the producer's claim. An omitted entry in a difference inherits the base while an explicit empty array replaces it.
 * @evidence contracts/testing.md#distinguishing-cases A surviving dependency cannot justify a filtered list. A later claim can still rely on that damaged list until a fresh whole answer arrives. The graph and valid inputs survive.
 * @evidence contracts/testing.md#execution-ownership The unit uses authored JSON and in-memory answers. No host or project is opened.
 */
export function test_transform_envelope_requires_complete_dependency_lists(): void {
  const graph = { edges: { "a.ts": ["b.ts"] }, globals: [], configs: [] };
  const decode = (fields: object) =>
    parseNativeTransformOutput(
      JSON.stringify({ typescript: {}, graph, ...fields }),
      "",
    );
  const claim = { dependenciesComplete: ["a.ts"] };
  for (const dependencies of [
    { "a.ts": ["extra.ts", 42] },
    { "a.ts": [""] },
    { "./a.ts": null },
    { "a.ts": "b.ts" },
    null,
    [],
  ]) {
    const result = decode({ dependencies, ...claim });
    assert.equal(
      result.dependenciesComplete,
      undefined,
      "malformed dependencies narrowed watch inputs",
    );
    assert.deepEqual(result.graph, graph);
  }
  const base = decode({ dependencies: { "a.ts": ["b.ts"] }, ...claim });
  const held = ResidentTransformLineage.hold("one", base);
  const delta = { base: "one", same: ["dependenciesComplete"] };
  const partial = ResidentTransformLineage.join(
    decode({ dependencies: { "a.ts": [null, "extra.ts"] }, delta }),
    held,
  );
  assert.deepEqual(partial.dependencies, { "a.ts": ["extra.ts"] });
  assert.equal(partial.dependenciesComplete, undefined);
  const renewed = ResidentTransformLineage.join(
    decode({ delta: { base: "two" }, ...claim }),
    ResidentTransformLineage.hold("two", partial),
  );
  assert.equal(renewed.dependenciesComplete, undefined);
  const whole = ResidentTransformLineage.join(
    decode(claim),
    ResidentTransformLineage.hold("three", renewed),
  );
  assert.deepEqual(whole.dependenciesComplete, ["a.ts"]);
  assert.equal(whole.dependencies, undefined);
  const emptied = ResidentTransformLineage.join(
    decode({ dependencies: { "a.ts": [] }, delta }),
    held,
  );
  assert.deepEqual(emptied.dependencies, { "a.ts": [] });
  assert.deepEqual(emptied.dependenciesComplete, ["a.ts"]);
  assert.deepEqual(
    ResidentTransformLineage.join(decode({ delta }), held).dependencies,
    base.dependencies,
  );
  assert.throws(
    () => decode({ delta: { base: "one", removed: [["a.ts"]] } }),
    /invalid resident transform difference/,
  );
}
