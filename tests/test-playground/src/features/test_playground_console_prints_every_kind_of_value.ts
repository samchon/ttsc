import assert from "node:assert/strict";

import { describeConsoleValue } from "../../../../packages/playground/src/react/internal/describeConsoleValue";

/**
 * Verifies the console shows the content of every kind of JavaScript value and
 * stays bounded for values that grow with each level.
 *
 * JSON knows neither bigint nor symbol, and a date, a map, a set and a regular
 * expression have no enumerable members, so a printer built on either shows
 * them as `{}`. Execute exists to look at values, so each needs its own text.
 *
 * 1. Print primitives, built-in objects, containers and their empty forms.
 * 2. Print a cycle, a repeated reference, deep nesting, a throwing getter and an
 *    object that cannot be read.
 * 3. Print an object with more getters than the limit and arrays that hold 50
 *    values on each of five levels, and count the reads.
 *
 * @evidence contracts/testing.md#behavioral-verification The joined segments of describeConsoleValue equal the literal text of every value, one object's segments carry the tone of each piece, and oversized values end in a visible mark after a bounded number of reads.
 * @evidence contracts/testing.md#independent-expectations Expected texts are hand-written from the authored values and the documented console format; the read limit is the documented 2,000 pieces, of which every member needs at least one.
 * @evidence contracts/testing.md#distinguishing-cases A cycle against the same object twice, an empty against a filled container, a valid against an invalid date, a member that throws against a value that cannot be inspected, and depth against width. The nested arrays hold 312 million values, so an unbounded printer never returns.
 * @evidence contracts/testing.md#execution-ownership This unit calls the pure formatter in process. The React viewer only maps segments to colored spans and no browser runs.
 */
export function test_playground_console_prints_every_kind_of_value(): void {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const shared = { a: 1 };
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();

  const rows: [value: unknown, expected: string][] = [
    [undefined, "undefined"],
    [null, "null"],
    ['say "hi"\n', '"say \\"hi\\"\\n"'],
    [1.5, "1.5"],
    [Number.NaN, "NaN"],
    [10n, "10n"],
    [true, "true"],
    [Symbol("s"), "Symbol(s)"],
    [(): number => 1, "[Function]"],
    [new TypeError("bad"), "TypeError: bad"],
    [new Date(0), "1970-01-01T00:00:00.000Z"],
    [new Date(Number.NaN), "Invalid Date"],
    [/a+/gi, "/a+/gi"],
    [Promise.resolve(), "[object Promise]"],
    [[1, [2, "x"]], '[1, [2, "x"]]'],
    [[], "[]"],
    [{ a: 1, b: { c: null } }, "{ a: 1, b: { c: null } }"],
    [{}, "{}"],
    [Object.create(null), "{}"],
    [new (class Empty {})(), "{}"],
    [new Set([1, "a"]), 'Set(2) { 1, "a" }'],
    [new Set(), "Set(0) {}"],
    [
      new Map<unknown, unknown>([["k", new Date(0)]]),
      'Map(1) { "k" => 1970-01-01T00:00:00.000Z }',
    ],
    [new Map(), "Map(0) {}"],
    [Uint8Array.of(1, 2), "Uint8Array(2) [1, 2]"],
    [cycle, "{ self: [Circular] }"],
    [[shared, shared], "[{ a: 1 }, { a: 1 }]"],
    [[[[[[[1]]]]]], "[[[[[[...]]]]]]"],
    [
      {
        get bad(): never {
          throw new Error("getter");
        },
        good: 1,
      },
      "{ bad: [Threw], good: 1 }",
    ],
    [revoked.proxy, "[Unreadable]"],
  ];
  assert.deepEqual(
    rows.map(([value]) => print(value)),
    rows.map(([, expected]) => expected),
  );

  assert.deepEqual(describeConsoleValue({ a: "x", n: 1 }), [
    { text: "{ ", tone: "text" },
    { text: "a", tone: "key" },
    { text: ": ", tone: "text" },
    { text: '"x"', tone: "string" },
    { text: ", ", tone: "text" },
    { text: "n", tone: "key" },
    { text: ": ", tone: "text" },
    { text: "1", tone: "number" },
    { text: " }", tone: "text" },
  ]);

  let reads = 0;
  const large = {};
  for (let index = 0; index < 5_000; ++index)
    Object.defineProperty(large, `k${index}`, {
      enumerable: true,
      get: () => ++reads,
    });
  assert.match(print(large), /^\{ k0: 1, k1: 2, .*, \.\.\. more \}$/);
  assert.ok(reads <= 2_000, `${reads} members were read`);

  let nested: unknown = 1;
  for (let level = 0; level < 5; ++level) nested = Array(50).fill(nested);
  assert.match(print(nested), /\.\.\. more\]$/);
}

/** The text a console line shows for one argument. */
function print(value: unknown): string {
  return describeConsoleValue(value)
    .map(({ text }) => text)
    .join("");
}
