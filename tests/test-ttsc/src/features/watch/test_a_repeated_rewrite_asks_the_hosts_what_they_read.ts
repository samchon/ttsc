import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRewrites } from "../../internal/AuthoredRewrites";

/**
 * Verifies a file that every build writes again asks for a build only when a
 * host holds another text of it (samchon/ttsc#2881).
 *
 * A generator writes its output with equal bytes in every build. A build for
 * each of them would never let the watch rest, and only the readers can tell
 * such a writing from an edit that was taken back.
 *
 * 1. Write the file again in two builds that follow each other: the second one
 *    puts a question instead of asking for a build.
 * 2. Wait for the watch: it does not rest while the question is open.
 * 3. Answer that all texts are equal, and that one differs: only the difference
 *    asks for a build, and it does so at once.
 *
 * @evidence contracts/testing.md#behavioral-verification The real client of the watch decides the second writing by the answer, and its idle barrier ends with it.
 * @evidence contracts/testing.md#independent-expectations Equal texts need no build and a different one needs the next; both answers are written by the case.
 * @evidence contracts/testing.md#distinguishing-cases The same two builds stand under both answers, and no delay starts in either.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The worker, the hosts and the delays belong to the case, so no thread or clock is waited for.
 */
export async function test_a_repeated_rewrite_asks_the_hosts_what_they_read(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, answer, expected] of [
    ["equal texts", "same", []],
    ["another text", "moved", [AuthoredRewrites.SOURCE]],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const watch = new AuthoredRewrites();
      watch.first();
      watch.client.beginBuild();
      assert.deepEqual(watch.rewrite(), []);
      let idle = false;
      const waiting = watch.client.whenIdle().then(() => (idle = true));
      watch.accept();
      await AuthoredRewrites.turn();
      assert.equal(idle, false, "the question is still open");
      await watch.answer(answer);
      await waiting;
      assert.deepEqual(watch.take(), expected);
      assert.deepEqual(watch.delays, []);
    });
  ledger.throwIfFailed("an answer of the hosts led to the wrong builds");
}
