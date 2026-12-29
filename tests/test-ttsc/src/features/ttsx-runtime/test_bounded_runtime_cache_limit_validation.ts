import assert from "node:assert/strict";

import { BoundedRuntimeCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/BoundedRuntimeCache";

/**
 * Verify that `BoundedRuntimeCache.FifoMap` and `FifoSet` reject non-positive,
 * fractional, `NaN`, and non-finite capacity limits upfront and still enforce
 * `size <= 1` when storing `undefined` keys or values.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `FifoMap` and `FifoSet` constructor limit validation across invalid boundaries and single-slot eviction with `undefined` keys and values.
 * @evidence contracts/testing.md#independent-expectations Asserts `RangeError` throws on every invalid limit and verifies exact size and membership transitions at `limit = 1`.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts `0`, `-1`, `1.5`, `NaN`, and `Infinity` rejections against valid `limit = 1` eviction of `undefined` entries.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test with zero filesystem access, process spawns, timers, or global mutations.
 */
export function test_bounded_runtime_cache_limit_validation(): void {
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => new BoundedRuntimeCache.FifoMap<string, number>(invalid),
      RangeError,
    );
    assert.throws(
      () => new BoundedRuntimeCache.FifoSet<string>(invalid),
      RangeError,
    );
  }

  const map = new BoundedRuntimeCache.FifoMap<string | undefined, number>(1);
  map.set(undefined, 1);
  assert.equal(map.size, 1);
  assert.equal(map.has(undefined), true);
  map.set("a", 2);
  assert.equal(map.size, 1);
  assert.equal(map.has(undefined), false);
  assert.equal(map.get("a"), 2);

  const set = new BoundedRuntimeCache.FifoSet<string | undefined>(1);
  set.add(undefined);
  assert.equal(set.size, 1);
  assert.equal(set.has(undefined), true);
  set.add("x");
  assert.equal(set.size, 1);
  assert.equal(set.has(undefined), false);
  assert.equal(set.has("x"), true);
}
