import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRewrites } from "../../internal/AuthoredRewrites";

/**
 * Verifies a file written again with its former text asks for one more build
 * only when a build may have read what stood between (samchon/ttsc#2306).
 *
 * Without the build, a program stays that was made from a text nobody has. A
 * build for every such writing repeats a result that is right.
 *
 * 1. Write the file before the first build of the watch.
 * 2. Write it a minute before a build began, and then while it runs.
 * 3. Write it a minute after a build ended, and then during the next one.
 *
 * @evidence contracts/testing.md#behavioral-verification The real client of the watch decides each writing, and the case reads the builds it asks for.
 * @evidence contracts/testing.md#independent-expectations Each time lies an authored distance from the build beside it, and only a build that runs can read a text in between.
 * @evidence contracts/testing.md#distinguishing-cases The same writing stands before, during and after a build. The one during the build asks for the next one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The worker and the delays belong to the case, so no thread or clock is waited for.
 */
export function test_a_rewrite_asks_for_a_build_only_where_one_may_have_read_it(): void {
  const ledger = new TestFailureLedger();
  const source = AuthoredRewrites.SOURCE;

  ledger.row("no build ran yet", () => {
    assert.deepEqual(new AuthoredRewrites().rewrite(Date.now()), []);
  });
  ledger.row("before and during a build", () => {
    const watch = new AuthoredRewrites();
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(Date.now() - 60_000), [], "before");
    assert.deepEqual(watch.rewrite(), [source], "during");
    assert.equal(watch.questions.length, 0, "it needs no question");
  });
  ledger.row("after a build and during the next", () => {
    const watch = new AuthoredRewrites();
    watch.pass(1);
    assert.deepEqual(watch.rewrite(Date.now() + 60_000), [], "after");
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(), [source], "during the next");
  });
  ledger.throwIfFailed("a rewrite asked for the wrong builds");
}
