import assert from "node:assert/strict";

import { stableStringify } from "../../../../../packages/unplugin/src/core/transform/utils/stableStringify";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the text of a cache identity ignores the order of keys and nothing
 * else, and refuses a value that has no text.
 *
 * Two hosts write the same options in different orders and must share one
 * generation. A value without a text would give every such request one
 * identity.
 *
 * 1. Write records in two key orders, and one object at two places.
 * 2. Write two item orders, an absent member and an absent item.
 * 3. Write an absent value and a cycle, and require an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The serializer of the unplugin cache runs on each value, and its complete text is compared.
 * @evidence contracts/testing.md#independent-expectations Every text is written by hand from the rules of JSON with the keys in lexical order.
 * @evidence contracts/testing.md#distinguishing-cases The order of keys against that of items, a member left out against an item written as null, and a shared object against a cycle.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files.
 */
export function test_a_cache_text_ignores_only_the_order_of_keys(): void {
  const ledger = new TestFailureLedger();
  const shared = { y: 2, x: 1 };
  for (const [name, value, text] of [
    [
      "one key order",
      { a: [2, 1], b: { c: 1, d: 2 } },
      '{"a":[2,1],"b":{"c":1,"d":2}}',
    ],
    [
      "another key order",
      { b: { d: 2, c: 1 }, a: [2, 1] },
      '{"a":[2,1],"b":{"c":1,"d":2}}',
    ],
    ["another item order", { a: [1, 2] }, '{"a":[1,2]}'],
    [
      "one object at two places",
      { b: shared, a: [shared] },
      '{"a":[{"x":1,"y":2}],"b":{"x":1,"y":2}}',
    ],
    ["an absent member", { b: 1, a: undefined }, '{"b":1}'],
    ["an absent item", [undefined], "[null]"],
  ] as [string, unknown, string][])
    ledger.row(name, () => assert.equal(stableStringify(value), text));
  ledger.row("an absent value", () =>
    assert.throws(() => stableStringify(undefined), {
      name: "TypeError",
      message: "The value has no JSON serialization.",
    }),
  );
  ledger.row("a cycle", () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    assert.throws(() => stableStringify(cycle), { name: "TypeError" });
  });
  ledger.throwIfFailed("the text of a cache identity");
}
