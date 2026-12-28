import assert from "node:assert/strict";

import { attemptEach } from "../../../../../packages/ttsc/src/system/process/attemptEach";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `attemptEach` gives every member its turn, whatever the others did,
 * and loses no failure.
 *
 * It closes handles. One that stays open because another one failed keeps the
 * process alive.
 *
 * 1. Without a failure nothing is thrown, and the first step runs before the
 *    members.
 * 2. A single failure is thrown as it is, wherever it happened.
 * 3. Several failures are thrown together, in order, and the message names each.
 * 4. A value that is no `Error` counts as a failure too, `undefined` included.
 * 5. A member that an attempt adds to the group has its turn as well.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual function runs. The visited members, the identity of what is thrown and its message are compared.
 * @evidence contracts/testing.md#independent-expectations The orders and messages are literals, and each thrown value is created here.
 * @evidence contracts/testing.md#distinguishing-cases A loop that ends at a failure fails steps 2 and 3, one that wraps a single failure fails step 2, and one that tests the thrown value instead of the throw fails step 4.
 * @evidence contracts/testing.md#execution-ownership Callbacks in memory. No handle, timer or process is used.
 */
export function test_attempteach_visits_every_member_and_throws_afterwards(): void {
  const failures = new TestFailureLedger();
  const one = new Error("one");
  const two = new Error("two");
  for (const [name, thrown, order, expected] of [
    ["1. no failure", {}, ["first", "a", "b", "c"], []],
    ["2. the first step", { first: one }, ["first", "a", "b", "c"], [one]],
    ["2. a member", { a: one }, ["first", "a", "b", "c"], [one]],
    ["2. the last member", { c: one }, ["first", "a", "b", "c"], [one]],
    [
      "3. two members",
      { a: two, c: one },
      ["first", "a", "b", "c"],
      [two, one],
    ],
    [
      "3. the first step and a member",
      { first: one, b: two },
      ["first", "a", "b", "c"],
      [one, two],
    ],
    ["4. a text", { b: "text" }, ["first", "a", "b", "c"], ["text"]],
    ["4. undefined", { b: undefined }, ["first", "a", "b", "c"], [undefined]],
  ] as [string, Record<string, unknown>, string[], unknown[]][])
    failures.row(name, () => {
      const visited: string[] = [];
      const visit = (member: string): void => {
        visited.push(member);
        if (member in thrown) throw thrown[member];
      };
      const told = caught(() =>
        attemptEach(["a", "b", "c"], visit, () => visit("first")),
      );
      assert.deepEqual(visited, order);
      assert.equal(told.length, expected.length === 0 ? 0 : 1);
      if (expected.length < 2) return assert.equal(told[0], expected[0]);
      const joined = told[0];
      assert.ok(joined instanceof AggregateError);
      assert.equal(joined.errors.length, expected.length);
      for (const [index, error] of expected.entries())
        assert.equal(joined.errors[index], error);
    });
  failures.row("3. the message", () => {
    const [joined] = caught(() =>
      attemptEach([one, "text", two], (error) => {
        throw error;
      }),
    );
    assert.equal((joined as Error).message, "ttsc: 3 failures: one; text; two");
  });
  failures.row("5. a member added meanwhile", () => {
    const group = new Set(["a"]);
    const visited: string[] = [];
    attemptEach(group, (member) => {
      visited.push(member);
      group.add("b");
    });
    assert.deepEqual(visited, ["a", "b"]);
  });
  failures.row("an empty group", () => {
    assert.deepEqual(
      caught(() => attemptEach([], () => assert.fail("nothing to visit"))),
      [],
    );
  });
  failures.throwIfFailed("a member was passed over, or a failure was lost");
}

/** What a call throws, as the only element, or nothing. */
function caught(call: () => void): unknown[] {
  try {
    call();
  } catch (error) {
    return [error];
  }
  return [];
}
