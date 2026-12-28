import assert from "node:assert/strict";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRewrites } from "../../internal/AuthoredRewrites";

/** The longest delay of a Node timer. */
const LONGEST = 2 ** 31 - 1;

/**
 * Verifies a file that builds write again, and that nobody can tell about, is
 * followed by a later build whose delay grows only by its own builds
 * (samchon/ttsc#2884).
 *
 * Without the later build, an edit that was taken back can stay in the program.
 * With one at once, a generator never lets the watch rest.
 *
 * 1. Let nobody know, let the question fail, and meet the writing in the very
 *    build that was asked for: the delay doubles from one second. A build of
 *    another reason leaves the build that waits as it is.
 * 2. Learn of a difference while a build waits, or write the file again after
 *    builds without it: a build is asked for at once and stands for the other.
 * 3. Let the build asked for pass without a writing: the next one is a first one
 *    again.
 * 4. Double up to the longest delay of a timer, and write a config again, which
 *    no host is asked about.
 *
 * @evidence contracts/testing.md#behavioral-verification The real client of the watch starts each delay through the supplied timer and asks for the build when the case lets it end.
 * @evidence contracts/testing.md#independent-expectations The first second, its doubling and the largest timer of Node are written here.
 * @evidence contracts/testing.md#distinguishing-cases The build that was asked for stands against builds of another reason, an unknown answer against a failed question, equal texts and a difference, and a source against a config.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The worker, the hosts and the delays belong to the case, so no thread or clock is waited for.
 */
export async function test_a_rewrite_nobody_can_tell_about_waits_longer_each_time(): Promise<void> {
  const ledger = new TestFailureLedger();
  const source = AuthoredRewrites.SOURCE;
  /** Run a case on a watch whose first build wrote the file again. */
  const row = (
    name: string,
    body: (watch: AuthoredRewrites) => Promise<void>,
  ): Promise<void> =>
    ledger.rowAsync(name, () => {
      const watch = new AuthoredRewrites();
      watch.first();
      return body(watch);
    });

  await row("the build asked for meets the writing", async (watch) => {
    assert.deepEqual(await watch.build("unknown"), []);
    assert.deepEqual(watch.delays, [1_000]);
    assert.deepEqual(watch.elapse(), [source]);
    assert.deepEqual(await watch.build(new Error("pipe closed")), []);
    assert.deepEqual(watch.delays, [2_000], "a failed question tells nothing");
    // Another reason starts builds that write it. The request stands, also
    // when one of them is proved, and its delay does not grow.
    assert.deepEqual(await watch.build("unknown"), []);
    assert.deepEqual(await watch.build("same"), []);
    assert.deepEqual(watch.delays, [2_000]);
    assert.deepEqual(watch.elapse(), [source]);
    // The request came while a build ran, so the next one is the one it asked
    // for, and what the running one met needs no other.
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(), []);
    await watch.answer("unknown");
    assert.deepEqual(watch.delays, [4_000]);
    assert.deepEqual(watch.elapse(), [source]);
    assert.deepEqual(watch.rewrite(), []);
    await watch.answer("unknown");
    assert.deepEqual(watch.delays, []);
    watch.client.endBuild();
    assert.deepEqual(await watch.build("unknown"), []);
    assert.deepEqual(watch.delays, [8_000]);
  });
  await row("a difference while a build waits", async (watch) => {
    await watch.build("unknown");
    assert.deepEqual(watch.delays, [1_000]);
    assert.deepEqual(await watch.build("moved"), [source]);
    assert.deepEqual(watch.delays, []);
  });
  await row("a first writing while a build waits", async (watch) => {
    await watch.build("unknown");
    watch.pass(2);
    watch.client.beginBuild();
    assert.deepEqual(watch.delays, [1_000], "other builds leave it");
    assert.deepEqual(watch.rewrite(), [source]);
    assert.deepEqual(watch.delays, []);
  });
  await row("the build asked for passes without one", async (watch) => {
    await watch.build("unknown");
    assert.deepEqual(watch.elapse(), [source]);
    watch.pass(2);
    watch.first();
    assert.deepEqual(await watch.build("unknown"), []);
    assert.deepEqual(watch.delays, [1_000]);
  });
  await row("the longest delay", async (watch) => {
    assert.deepEqual(await watch.build("unknown"), []);
    for (let last = 1_000; last < LONGEST; ) {
      watch.elapse();
      await watch.build("unknown");
      last = Math.min(last * 2, LONGEST);
      assert.deepEqual(watch.delays, [last]);
    }
    watch.elapse();
    await watch.build("unknown");
    assert.deepEqual(watch.delays, [LONGEST]);
    assert.deepEqual(await watch.build("moved"), [source]);
  });
  // This process reads a config on its own, so no host is asked about one.
  await ledger.rowAsync("a config", async () => {
    const watch = new AuthoredRewrites();
    const config: WatchInputChange = { kind: "config", path: "tsconfig.json" };
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(undefined, config), [config]);
    watch.client.beginBuild();
    assert.deepEqual(watch.rewrite(undefined, config), []);
    await AuthoredRewrites.turn();
    assert.equal(watch.questions.length, 0);
    assert.deepEqual(watch.delays, [1_000]);
    assert.deepEqual(watch.elapse(), [config]);
  });
  ledger.throwIfFailed("a rewrite waited for the wrong time");
}
