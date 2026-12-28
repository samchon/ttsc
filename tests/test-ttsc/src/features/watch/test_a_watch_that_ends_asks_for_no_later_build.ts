import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRewrites } from "../../internal/AuthoredRewrites";

/**
 * Verifies a watch that closes, or loses its thread, drops the build that waits
 * and the question that is open.
 *
 * Otherwise a timer keeps a closed watch alive, or asks for a build after its
 * end.
 *
 * 1. Close a watch while a build waits and a host still has to answer. Let the
 *    host tell of a difference afterwards: no build is asked for.
 * 2. Lose the thread of a watch without a host while a build waits: the delay
 *    ends, and the loss is told once.
 *
 * @evidence contracts/testing.md#behavioral-verification The real client of the watch closes and fails, and the case reads its delays, its requests and what it told.
 * @evidence contracts/testing.md#independent-expectations Nothing may follow the end of a watch, and one lost thread is one failure.
 * @evidence contracts/testing.md#distinguishing-cases A joined end stands beside a lost one. In both a build waits before the end, and in the first the late answer would ask for one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The worker, the hosts and the delays belong to the case, so no thread or clock is waited for.
 */
export async function test_a_watch_that_ends_asks_for_no_later_build(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a closing watch", async () => {
    const watch = new AuthoredRewrites();
    watch.first();
    assert.deepEqual(await watch.build("unknown"), []);
    assert.deepEqual(watch.delays, [1_000]);
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(), []);
    const closed = watch.client.close();
    assert.deepEqual(watch.delays, [], "it drops what waits");
    await watch.answer("moved");
    assert.deepEqual(watch.take(), [], "it asks for no build");
    watch.accept();
    watch.end();
    await closed;
  });
  await ledger.rowAsync("a lost thread", async () => {
    const watch = new AuthoredRewrites(false);
    watch.first();
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(), [], "only the first one is at once");
    watch.client.endBuild();
    await AuthoredRewrites.turn();
    assert.deepEqual(watch.delays, [1_000]);
    const lost = new Error("lost");
    watch.end(lost);
    assert.deepEqual(watch.delays, []);
    assert.deepEqual(watch.failures, [lost]);
  });
  ledger.throwIfFailed("something followed the end of a watch");
}
