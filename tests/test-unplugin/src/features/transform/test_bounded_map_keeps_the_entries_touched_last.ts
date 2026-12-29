import assert from "node:assert/strict";

import { BoundedMap } from "../../../../../packages/unplugin/src/core/transform/utils/BoundedMap";

/**
 * Verifies a bounded map evicts its least recently used entry and holds nothing
 * under a cap below one.
 *
 * Every cache of the adapter relies on this bound. A cap that is not a number
 * must not let a cache grow without end.
 *
 * 1. Promote an entry that is older than a stored `undefined`, then overflow.
 * 2. Look an absent key up and assert it stays absent.
 * 3. Write under zero, negative, `NaN` and fractional caps.
 *
 * @evidence contracts/testing.md#behavioral-verification Both operations run on one real Map, whose keys are compared in order.
 * @evidence contracts/testing.md#independent-expectations The surviving keys follow from the written order of use, and a cap holds the whole entries that fit in it.
 * @evidence contracts/testing.md#distinguishing-cases A touched entry stands against an untouched newer one, an absent key against a stored `undefined`, and 0.5 against 1.9.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored values.
 */
export function test_bounded_map_keeps_the_entries_touched_last(): void {
  const lru = new Map<string, number | undefined>();
  BoundedMap.set(lru, "a", 1, 2);
  BoundedMap.set(lru, "b", undefined, 2);
  assert.equal(BoundedMap.touch(lru, "a"), 1);
  BoundedMap.set(lru, "c", 3, 2);
  assert.deepEqual([...lru.keys()], ["a", "c"]);
  assert.equal(BoundedMap.touch(lru, "missing"), undefined);
  assert.equal(lru.has("missing"), false);
  BoundedMap.set(lru, "d", 4, 0);
  assert.equal(lru.size, 0);
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, -1);
  assert.equal(
    lru.size,
    0,
    "negative cap must clear the map instead of retaining entries",
  );
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, Number.NaN);
  assert.equal(
    lru.size,
    0,
    "NaN cap must clear the map instead of growing unboundedly",
  );
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, 0.5);
  assert.equal(lru.size, 0, "fractional cap below 1 must floor to 0 and clear");
  BoundedMap.set(lru, "x", 10, 1.9);
  BoundedMap.set(lru, "y", 20, 1.9);
  assert.deepEqual(
    [...lru.keys()],
    ["y"],
    "fractional cap >= 1 must floor to integer bound",
  );

  const set = new Set<string>();
  BoundedMap.add(set, "a", 2);
  BoundedMap.add(set, "b", 2);
  BoundedMap.add(set, "a", 2);
  BoundedMap.add(set, "c", 2);
  assert.deepEqual(
    [...set],
    ["a", "c"],
    "BoundedMap.add must promote re-added keys and evict oldest",
  );
  BoundedMap.add(set, "d", 0);
  assert.equal(set.size, 0, "BoundedMap.add with cap <= 0 must clear set");
}
