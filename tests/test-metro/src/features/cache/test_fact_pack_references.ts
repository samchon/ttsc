import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that damaged pack references cannot omit an input or throw during a
 * cache read (#2997).
 *
 * 1. Write two inputs and read the first and last positions together.
 * 2. Reject malformed names and positions before any store request.
 * 3. Check an absent position and a result with no inputs.
 * 4. Read from a store that refuses, and from one whose pack holds no list.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads stored references through TransformFactStore and counts calls to the backing store.
 * @evidence contracts/testing.md#independent-expectations Two authored facts occupy positions zero and one. A named pack contributes at least one fact.
 * @evidence contracts/testing.md#distinguishing-cases Empty evidence differs from an empty list. Coercible values, holes, invalid digests and out-of-range integers exercise separate checks.
 * @evidence contracts/testing.md#execution-ownership This exported unit uses only an in-memory store.
 */
export async function test_fact_pack_references(): Promise<void> {
  const { createMemoryStore, evidence } = FactPackFixture;
  const raw = createMemoryStore();
  const pair = evidence("left", "right");
  const stored = await new TransformFactStore(raw).write(pair);
  const [digest] = Object.keys(stored.facts);
  assert.ok(digest);
  const ledger = new TestFailureLedger();
  let reads = 0;
  const reader = new TransformFactStore({
    ...raw,
    get(key) {
      ++reads;
      return raw.get(key);
    },
  });
  for (const [label, facts] of [
    ["empty", { [digest]: [] }],
    ["string", { [digest]: ["0"] }],
    ["nested", { [digest]: [[1]] }],
    ["object", { [digest]: [{ toString: 0 }] }],
    ["hole", { [digest]: Array(1) }],
    ["negative", { [digest]: [-1] }],
    ["fraction", { [digest]: [0.5] }],
    ["outside array range", { [digest]: [2 ** 32 - 1] }],
    ["truncated", { [digest.slice(1)]: [0] }],
    ["non-hex", { ["z".repeat(64)]: [0] }],
    ["bad sibling", { [digest]: [0], ["a".repeat(64)]: [] }],
  ] as const)
    await ledger.rowAsync(label, async () => {
      assert.equal(await reader.read({ ...stored, facts }), undefined);
    });
  ledger.row("malformed references cost no reads", () =>
    assert.equal(reads, 0),
  );
  assert.deepEqual(await reader.read({ ...stored, facts: {} }), evidence());
  assert.deepEqual(await reader.read(stored), pair);
  assert.equal(
    await reader.read({ ...stored, facts: { [digest]: [0, 2] } }),
    undefined,
  );
  for (const [label, get] of [
    ["refused", () => assert.fail("the disk is gone")],
    ["no key", () => ({})],
    ["no list", () => ({ unstable_ttscMetroFacts: { length: 0 } })],
    [
      "non-array with map",
      () => ({
        unstable_ttscMetroFacts: {
          map: (fn: (entry: unknown) => unknown) => pair.inputs.map(fn),
        },
      }),
    ],
    ["no record", () => "facts"],
  ] as const)
    await ledger.rowAsync(label, async () => {
      const damaged = new TransformFactStore({ ...raw, get });
      assert.equal(await damaged.read(stored), undefined);
    });
  ledger.throwIfFailed("fact pack reference decoding");
}
