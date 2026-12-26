import assert from "node:assert/strict";

import { appendItems } from "../../../../../packages/ttsc/src/internal/appendItems";

/**
 * Verifies wide work queues preserve every item in order (#3181).
 *
 * 1. Append an array larger than the runtime argument limit after a prefix.
 * 2. Append its distinct values as a set and check the complete sequence.
 * 3. Append an array to itself and require exactly one copy of the prefix.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production append operation on array, set and shared inputs.
 * @evidence contracts/testing.md#independent-expectations Paired values repeat in the array and occur once in the set. The initial value precedes both groups.
 * @evidence contracts/testing.md#distinguishing-cases Spreading the collection exceeds the call limit. Removing duplicates from the array or changing insertion order breaks the sequence.
 * @evidence contracts/testing.md#execution-ownership Each collection belongs to this test.
 */
export function test_append_items_preserves_wide_collections(): void {
  const width = 262_144;
  const values = Array.from({ length: 2 * width }, (_, i) => i >> 1);
  const unique = new Set(values);
  const queue = [-1];
  appendItems(queue, values);
  appendItems(queue, unique);
  assert.equal(queue.length, 1 + 3 * width);
  assert.equal(queue[0], -1);
  for (let i = 0; i < width; ++i) {
    assert.equal(queue[1 + 2 * i], i);
    assert.equal(queue[2 + 2 * i], i);
    assert.equal(queue[1 + 2 * width + i], i);
  }
  assert.equal(values.length, 2 * width);
  assert.equal(unique.size, width);
  const same = [1, 2];
  appendItems(same, same);
  assert.deepEqual(same, [1, 2, 1, 2]);
}
