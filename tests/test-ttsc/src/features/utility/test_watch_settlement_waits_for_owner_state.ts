import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";

import { WatchSettlement } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchSettlement";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a watch counts as settled only after its owner was idle for a whole
 * query, because queued work can stay silent until it starts.
 *
 * 1. Ask an idle owner, and require one publication.
 * 2. Hold two waits through queued and then running work, and require both to ask
 *    again after each change.
 * 3. Change the owner while it answers, and require another query.
 * 4. Fail the owner during a wait, in a query and in the publication, and require
 *    its own error.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production settlement with controlled owner state. Whole turns of the event loop pass before a wait counts as pending, and the number of queries shows that it has asked again.
 * @evidence contracts/testing.md#independent-expectations Two waits ask once at first and once more after each change, so the counts 2, 4 and 6 follow from the authored changes. A failure must be the same object.
 * @evidence contracts/testing.md#distinguishing-cases A change from queued to running work contrasts with one to idle; a wait that ends at any change completes at the first of them. An idle answer with a change in it contrasts with one without.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc feature runner discovers this portable unit; it directly imports the authored settlement class and creates only promises and mutable owner state, without processes, watchers, compilers or filesystem setup.
 */
export async function test_watch_settlement_waits_for_owner_state(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("an idle owner", async () => {
    let publications = 0;
    await new WatchSettlement().wait(
      async () => true,
      () => {
        ++publications;
      },
    );
    assert.equal(publications, 1);
  });

  await ledger.rowAsync("queued and running work", async () => {
    const state = new WatchSettlement();
    await state.wait(async () => true);
    let queued = true;
    let running = false;
    let queries = 0;
    let completed = 0;
    const idle = async (): Promise<boolean> => {
      ++queries;
      return !queued && !running;
    };
    const first = state.wait(idle).then(() => ++completed);
    const second = state.wait(idle).then(() => ++completed);
    await turn();
    assert.equal(completed, 0);
    assert.equal(queries, 2);
    queued = false;
    running = true;
    state.changed();
    await turn();
    assert.equal(queries, 4);
    assert.equal(completed, 0);
    running = false;
    state.changed();
    await Promise.all([first, second]);
    assert.equal(queries, 6);
    assert.equal(completed, 2);
  });

  await ledger.rowAsync("a change during a query", async () => {
    const state = new WatchSettlement();
    const decisions: ((idle: boolean) => void)[] = [];
    let accepted = false;
    const delayed = state
      .wait(
        () =>
          new Promise<boolean>((resolve) => {
            decisions.push(resolve);
          }),
      )
      .then(() => {
        accepted = true;
      });
    assert.equal(decisions.length, 1);
    state.changed();
    decisions[0]!(true);
    await turn();
    assert.equal(accepted, false);
    assert.equal(decisions.length, 2);
    decisions[1]!(true);
    await delayed;
    assert.equal(accepted, true);
  });

  const original = new Error("Owner closed with queued work");
  await ledger.rowAsync("an owner that ends during a wait", async () => {
    const state = new WatchSettlement();
    let closed = false;
    const pending = state.wait(async () => {
      if (closed) throw original;
      return false;
    });
    // The rejection is awaited below, and must not count as unhandled before.
    pending.catch(() => {});
    await turn();
    closed = true;
    state.changed();
    await assert.rejects(pending, (error: unknown) => error === original);
    // The ended wait must not hear of later changes.
    state.changed();
  });
  await ledger.rowAsync("a query that fails", () =>
    assert.rejects(
      new WatchSettlement().wait(async () => {
        throw original;
      }),
      (error: unknown) => error === original,
    ),
  );
  await ledger.rowAsync("a publication that fails", () =>
    assert.rejects(
      new WatchSettlement().wait(
        async () => true,
        async () => {
          throw original;
        },
      ),
      (error: unknown) => error === original,
    ),
  );
  ledger.throwIfFailed("A watch settled at the wrong moment");
}
