import assert from "node:assert/strict";

import { ResidentTransformLineage } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformLineage";

/**
 * Verifies a resident answer of differences joins to the held answer and gives
 * the whole answer the host would have sent.
 *
 * `TtscCompiler.transformAsync` returns the joined answer, so a wrong rule
 * would hand a bundler stale text, a stale source map or a lost file. The
 * difference here is written by hand from the protocol rules: changed entries,
 * removed keys per section, a `typescript` entry replacing its source map, and
 * list sections marked `same`.
 *
 * 1. Join a difference that changes, removes and keeps files, and require the
 *    whole next answer.
 * 2. Pass a whole answer through, and keep a file named `__proto__` as an own
 *    entry.
 * 3. Keep a held text a caller moved behind a getter, without calling it.
 * 4. Require a difference from another answer to fail.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls ResidentTransformLineage.hold and join and compares their result.
 * @evidence contracts/testing.md#independent-expectations The expected answer is the literal whole answer, written separately from the difference.
 * @evidence contracts/testing.md#distinguishing-cases A reprinted file without a map drops the held map, a removed file drops its map, an unchanged file keeps its map, a `same` list keeps the held one, a held getter is carried uncalled, and a wrong base fails.
 * @evidence contracts/testing.md#execution-ownership The case runs in memory.
 */
export function test_resident_transform_lineage_joins_a_difference_to_the_held_answer(): void {
  const map = (file: string) => ({
    version: 3 as const,
    file,
    sources: [file],
    names: [],
    mappings: "AAAA",
  });
  const held = ResidentTransformLineage.hold("g1", {
    typescript: {
      "a.ts": "a1",
      "b.ts": "b1",
      "c.ts": "c1",
      "d.ts": "d1",
    },
    sourceMaps: {
      "a.ts": map("a.ts"),
      "b.ts": map("b.ts"),
      "c.ts": map("c.ts"),
    },
    dependencies: { "a.ts": ["b.ts"], "c.ts": ["d.ts"] },
    dependenciesComplete: ["a.ts", "c.ts"],
  });
  const joined = ResidentTransformLineage.join(
    {
      typescript: { "b.ts": "b2", "e.ts": "e1" },
      sourceMaps: { "e.ts": map("e.ts") },
      dependencies: { "e.ts": ["a.ts"] },
      delta: {
        base: "g1",
        removed: { typescript: ["c.ts"], dependencies: ["c.ts"] },
        same: ["dependenciesComplete"],
      },
    },
    held,
  );
  assert.deepEqual(joined, {
    typescript: { "a.ts": "a1", "b.ts": "b2", "d.ts": "d1", "e.ts": "e1" },
    sourceMaps: { "a.ts": map("a.ts"), "e.ts": map("e.ts") },
    dependencies: { "a.ts": ["b.ts"], "e.ts": ["a.ts"] },
    dependenciesComplete: ["a.ts", "c.ts"],
  });

  const whole = {
    typescript: JSON.parse('{"__proto__":"p1"}') as Record<string, string>,
  };
  const passed = ResidentTransformLineage.join(whole, held);
  assert.deepEqual(Object.keys(passed.typescript), ["__proto__"]);
  const proto = ResidentTransformLineage.join(
    {
      typescript: JSON.parse('{"__proto__":"p2"}') as Record<string, string>,
      delta: { base: "g2" },
    },
    ResidentTransformLineage.hold("g2", whole),
  );
  assert.equal(Object.hasOwn(proto.typescript, "__proto__"), true);
  assert.equal(proto.typescript["__proto__"], "p2");

  const spilled: Record<string, string> = { "b.ts": "b1" };
  let reads = 0;
  Object.defineProperty(spilled, "a.ts", {
    configurable: true,
    enumerable: true,
    get: () => {
      reads += 1;
      return "a1";
    },
  });
  const carried = ResidentTransformLineage.join(
    { typescript: { "b.ts": "b2" }, delta: { base: "g3" } },
    ResidentTransformLineage.hold("g3", { typescript: spilled }),
  );
  assert.equal(reads, 0);
  assert.equal(
    typeof Object.getOwnPropertyDescriptor(carried.typescript, "a.ts")?.get,
    "function",
  );
  assert.deepEqual({ ...carried.typescript }, { "a.ts": "a1", "b.ts": "b2" });
  assert.equal(reads, 1);

  assert.throws(
    () =>
      ResidentTransformLineage.join(
        { typescript: {}, delta: { base: "other" } },
        held,
      ),
    /does not hold/,
  );
  assert.throws(
    () =>
      ResidentTransformLineage.join(
        { typescript: {}, delta: { base: "g1" } },
        undefined,
      ),
    /does not hold/,
  );
}
