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
 * 3. Encode values that have no text of their own, and require an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The exported encoder of the key runs on each value, and its complete text is compared.
 * @evidence contracts/testing.md#independent-expectations Every text is written by hand from JSON's grammar and the two documented markers.
 * @evidence contracts/testing.md#distinguishing-cases Key order against item order, five spellings of nothing beside each other, and each kind of refused value.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files.
 */
export function test_key_encoding_keeps_order_and_absence_apart(): void {
  const text = '{"a":[2,1],"b":{"c":"\\"","d":true}}';
  assert.equal(stableStringify({ a: [2, 1], b: { c: '"', d: true } }), text);
  assert.equal(stableStringify({ b: { d: true, c: '"' }, a: [2, 1] }), text);

  for (const [value, expected] of [
    [[null], "[null]"],
    [[undefined], "[undefined]"],
    [new Array(1), "[hole]"],
    [["undefined", "hole", "null"], '["undefined","hole","null"]'],
    [[], "[]"],
    [{ a: undefined }, '{"a":undefined}'],
    [{}, "{}"],
  ] as const)
    assert.equal(stableStringify(value), expected);

  for (const value of [Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => stableStringify([value]), /non-finite number/);
  for (const value of [Symbol("key"), () => undefined])
    assert.throws(() => stableStringify({ value }), /unsupported primitive/);
  assert.throws(() => stableStringify(1n), TypeError);
}
