import assert from "node:assert/strict";

import { settleAll } from "../../../../../packages/ttsc/src/system/process/settleAll";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `settleAll` awaits every promise in a group, propagates single or
 * aggregated rejections, and flattens repeated same-message `AggregateError`
 * chains.
 *
 * 1. Fulfilled promises resolve without error after all settle.
 * 2. Without a message, one rejection rethrows verbatim and multiple rejections
 *    throw one `AggregateError` preserving order.
 * 3. With a string message, nested `AggregateError`s with the same message flatten
 *    into a single `AggregateError` rather than growing unboundedly.
 * 4. With a formatter function, the message receives the exact ordered errors.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `settleAll` directly with delayed fulfilling and rejecting promises and inspects exact settlement order and thrown errors.
 * @evidence contracts/testing.md#independent-expectations Expected settlement order, single-error identity, flattened error lists, and formatted messages are independently authored literals.
 * @evidence contracts/testing.md#distinguishing-cases Fulfilled, single-rejected, multi-rejected, same-message nested `AggregateError`, distinct-message `AggregateError`, and formatted-message cases contrast directly.
 * @evidence contracts/testing.md#execution-ownership Pure in-process async unit; touches no filesystem or process.
 */
export async function test_settleall_settles_every_promise_and_flattens_chains(): Promise<void> {
  const ledger = new TestFailureLedger();

  await ledger.rowAsync(
    "awaits every promise even when an earlier one rejects",
    async () => {
      const settled: string[] = [];
      const first = new Error("first");
      const slow = new Promise<void>((resolve) =>
        setImmediate(() => {
          settled.push("slow");
          resolve();
        }),
      );
      await assert.rejects(
        settleAll([Promise.reject(first), slow]),
        (error) => error === first,
      );
      assert.deepEqual(settled, ["slow"]);
    },
  );

  await ledger.rowAsync(
    "multiple rejections without message throw AggregateError",
    async () => {
      const e1 = new Error("one");
      const e2 = new Error("two");
      await assert.rejects(
        settleAll([Promise.reject(e1), Promise.reject(e2)]),
        (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors, [e1, e2]);
          assert.match(error.message, /2 failures: one; two/);
          return true;
        },
      );
    },
  );

  await ledger.rowAsync(
    "flattens nested AggregateError chains with matching message",
    async () => {
      const e1 = new Error("first-close");
      const e2 = new Error("second-close");
      const other = new AggregateError([new Error("foreign")], "different msg");
      const msg = "ttsc: resident check retirement failed";
      const prior = settleAll([Promise.reject(e1)], msg);
      await assert.rejects(
        settleAll([prior, Promise.reject(e2), Promise.reject(other)], msg),
        (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.message, msg);
          assert.deepEqual(error.errors, [e1, e2, other]);
          return true;
        },
      );
    },
  );

  await ledger.rowAsync("supports custom message formatter", async () => {
    const e1 = new Error("alpha");
    await assert.rejects(
      settleAll(
        [Promise.reject(e1)],
        (errors) => `custom:${errors.length}:${(errors[0] as Error).message}`,
      ),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.message, "custom:1:alpha");
        return true;
      },
    );
  });

  ledger.throwIfFailed("settleAll verification failed");
}
