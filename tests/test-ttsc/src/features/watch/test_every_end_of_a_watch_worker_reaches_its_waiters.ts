import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies every way a watch worker can end reaches the callers that wait, and
 * is told as a failure only when nobody asked for it.
 *
 * An end nobody hears leaves the watch waiting forever.
 *
 * 1. Refuse a message, then close cleanly: the refused one leaves nothing behind
 *    that the close would miss, and two closes are one.
 * 2. Refuse the close, by the port and by the worker: the thread is ended by
 *    force, and the caller hears it from the close alone.
 * 3. End the thread with an error after an accepted close, before any close, and
 *    under an open request behind an accepted close.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client runs against an authored worker, and the case reads its promises, its forced ends and the failures it tells.
 * @evidence contracts/testing.md#independent-expectations The exit codes and refusals are authored, and an end that was asked for is no failure of the watch.
 * @evidence contracts/testing.md#distinguishing-cases An accepted and a refused close, a clean and a failing exit, and an exit with and without an open request.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_every_end_of_a_watch_worker_reaches_its_waiters(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a clean close after a refused message", async () => {
    const { failures, topology, worker } = openWatchClient();
    worker.refusal = new Error("cannot be cloned");
    await assert.rejects(topology.refresh(false), /cannot be cloned/);
    worker.refusal = undefined;
    const closed = topology.close();
    assert.equal(topology.close(), closed, "one close is shared");
    await assert.rejects(topology.whenIdle(), /is closing/);
    worker.accept();
    worker.emit("exit", 0);
    await closed;
    assert.deepEqual(failures, []);
  });
  for (const by of ["port", "worker"] as const)
    await ledger.rowAsync(`a close refused by the ${by}`, async () => {
      const { failures, topology, worker } = openWatchClient();
      const reason = new Error("still open");
      if (by === "port") worker.refusal = reason;
      const refused = assert.rejects(topology.close(), /still open/);
      if (by === "worker") worker.reject(reason);
      await refused;
      assert.equal(worker.terminated, 1, "the thread is ended by force");
      assert.deepEqual(failures, [], "and its caller hears it from the close");
    });
  await ledger.rowAsync("a failing exit behind the close", async () => {
    const { failures, topology, worker } = openWatchClient();
    const crash = assert.rejects(topology.close(), /with code 3/);
    worker.accept();
    worker.emit("exit", 3);
    await crash;
    assert.equal(failures.length, 1);
  });
  await ledger.rowAsync("an exit nobody asked for", async () => {
    const { failures, topology, worker } = openWatchClient();
    const unanswered = assert.rejects(topology.whenIdle(), /with code 0/);
    worker.emit("exit", 0);
    await unanswered;
    await assert.rejects(topology.refresh(false), /with code 0/);
    await assert.rejects(topology.close(), /with code 0/);
    assert.equal(failures.length, 1, "one end is told once");
  });
  await ledger.rowAsync("an exit under an open request", async () => {
    const { topology, worker } = openWatchClient();
    const waiting = assert.rejects(topology.whenIdle(), /with code 0/);
    const cut = assert.rejects(topology.close(), /with code 0/);
    worker.accept();
    worker.emit("exit", 0);
    await Promise.all([waiting, cut]);
  });
  ledger.throwIfFailed("an end of the worker did not reach its waiters");
}
