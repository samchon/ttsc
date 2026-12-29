import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { stableStringify } from "../../../../../packages/metro/src/core/fingerprint";

/**
 * Verifies the text a cache key hashes ignores the order of keys and nothing
 * else.
 *
 * Two values with one text share a key, and Metro then serves the results of
 * one for the other. JSON itself writes an absent item and a non-finite number
 * as `null`.
 *
 * 1. Encode one record in two key orders.
 * 2. Encode null, undefined, an empty slot and the texts that spell them.
 * 3. Encode values that have no text of their own, including cyclic structures,
 *    and require a TypeError.
 *
 * @evidence contracts/testing.md#behavioral-verification The exported encoder of the key runs on each value, and its complete text is compared.
 * @evidence contracts/testing.md#independent-expectations Every text is written by hand from JSON's grammar and the two documented markers.
 * @evidence contracts/testing.md#distinguishing-cases Key order against item order, five spellings of nothing beside each other, shared acyclic references versus cyclic references, and each kind of refused value.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files.
 */
export function test_key_encoding_keeps_order_and_absence_apart(): void {
  const ledger = new TestFailureLedger();
  const text = '{"a":[2,1],"b":{"c":"\\"","d":true}}';
  ledger.row("object key order", () => {
    assert.equal(stableStringify({ a: [2, 1], b: { c: '"', d: true } }), text);
    assert.equal(stableStringify({ b: { d: true, c: '"' }, a: [2, 1] }), text);
  });

  const shared = { x: 1 };
  ledger.row("shared acyclic reference", () => {
    assert.equal(
      stableStringify({ first: shared, second: shared }),
      '{"first":{"x":1},"second":{"x":1}}',
    );
  });

  for (const [label, value, expected] of [
    ["null", [null], "[null]"],
    ["undefined", [undefined], "[undefined]"],
    ["sparse hole", new Array(1), "[hole]"],
    [
      "literal markers",
      ["undefined", "hole", "null"],
      '["undefined","hole","null"]',
    ],
    ["empty array", [], "[]"],
    ["undefined property", { a: undefined }, '{"a":undefined}'],
    ["empty object", {}, "{}"],
  ] as const)
    ledger.row(label, () => assert.equal(stableStringify(value), expected));

  for (const value of [Number.NaN, Number.POSITIVE_INFINITY])
    ledger.row(`non-finite ${String(value)}`, () =>
      assert.throws(() => stableStringify([value]), /non-finite number/),
    );
  for (const [label, value] of [
    ["symbol", Symbol("key")],
    ["function", () => undefined],
  ] as const)
    ledger.row(`unsupported ${label}`, () =>
      assert.throws(() => stableStringify({ value }), /unsupported primitive/),
    );
  ledger.row("bigint", () =>
    assert.throws(() => stableStringify(1n), TypeError),
  );
  ledger.row("cyclic object", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    assert.throws(() => stableStringify(cycle), /cyclic structure/);
  });
  ledger.row("cyclic array", () => {
    const cycle: unknown[] = [];
    cycle.push(cycle);
    assert.throws(() => stableStringify(cycle), /cyclic structure/);
  });
  ledger.throwIfFailed("stableStringify encoding");
}
