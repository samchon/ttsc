import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { nextTurn, openWatchWorker } from "../../internal/authorWatchChannel";

/**
 * Verifies the worker's end of a watch closes its topology at once and its port
 * only after the open barriers, and that a lost launcher closes it as well.
 *
 * A port closed too early loses the answer a launcher waits for. A topology
 * kept after its launcher left holds its watches forever.
 *
 * 1. Wait for idle, close, and wait for idle again: the topology closes, the later
 *    request is refused, and the port stays open.
 * 2. Let the first wait end: it is answered, and the port closes.
 * 3. Disconnect the launcher while it waits for idle: the topology closes, and
 *    nothing is sent. The watch of another launcher stays (samchon/ttsc#3124).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual worker entry serves authored topologies, and the case reads its answers and what it closes.
 * @evidence contracts/testing.md#independent-expectations The order of the requests fixes which one came before the close, and one end closes one topology once.
 * @evidence contracts/testing.md#distinguishing-cases A request before and one behind the close, and a launcher that closes beside one that is gone.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_a_watch_worker_closes_behind_its_open_barriers(): Promise<void> {
  const barrier = Promise.withResolvers<void>();
  let closes = 0;
  const { port } = openWatchWorker({
    close: () => void ++closes,
    whenIdle: () => barrier.promise,
  });
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a lost launcher", async () => {
    const pending = Promise.withResolvers<void>();
    let retired = 0;
    const lost = openWatchWorker({
      close: () => {
        ++retired;
        pending.resolve();
      },
      whenIdle: () => pending.promise,
    });
    lost.port.ask({ id: 1, method: "whenIdle" });
    lost.port.emit("close");
    assert.equal(retired, 1, "disconnected topology retained its watches");
    await nextTurn();
    assert.deepEqual(lost.port.posted, []);
    assert.equal(closes, 0, "its sibling stays");
  });
  await ledger.rowAsync("a close under an open barrier", async () => {
    const answers = (): [number, boolean][] =>
      port.posted
        .map((reply): [number, boolean] => {
          assert.ok("id" in reply);
          return [reply.id, reply.ok];
        })
        .sort(([left], [right]) => left - right);
    for (const [id, method] of [
      [101, "whenIdle"],
      [102, "close"],
      [103, "whenIdle"],
    ] as const)
      port.ask({ id, method });
    await nextTurn();
    assert.equal(closes, 1);
    assert.deepEqual(answers(), [
      [102, true],
      [103, false],
    ]);
    assert.equal(port.closed, 0, "a barrier still waits for its answer");
    barrier.resolve();
    await nextTurn();
    assert.deepEqual(answers(), [
      [101, true],
      [102, true],
      [103, false],
    ]);
    assert.equal(port.closed, 1);
  });
  ledger.throwIfFailed("the worker's end closed wrongly");
}
