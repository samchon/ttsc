import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies a watch whose plugins cannot be set up reports it, still checks with
 * the compiler, and sets them up again in every cycle.
 *
 * The repair can lie outside everything the watch reads, so no change it hears
 * tells that a new try is worth it.
 *
 * 1. Fail the setup in the first cycle and after an edit: each reports the cause,
 *    and the compiler checks.
 * 2. Repair it: the next cycle loads the plugins, and the new host is told that
 *    cycle's change.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs whole cycles; the plugin load, the host and the compiler are supplied and record what they were asked.
 * @evidence contracts/testing.md#independent-expectations Each load, check and status follows from whether the authored setup fails.
 * @evidence contracts/testing.md#distinguishing-cases A failure in the first cycle, one after an edit, and a repair.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_sets_failed_plugins_up_again(): Promise<void> {
  const { lint, log, open, reported, sources } = authorWatchHosts();
  const [a] = sources;
  const watch = open([lint]);
  try {
    // 1.
    watch.failSetup(new Error("the plugin does not link"));
    for (const change of [{}, { changed: [a] }]) {
      const failed = await watch.cycle(change);
      assert.equal(failed.status, 2);
      assert.match(failed.stderr, /the plugin does not link/);
      assert.deepEqual(log, ["load", "tsc runs check"]);
    }

    // 2. A new host is told the cycle's own change, as after a broken transport.
    watch.failSetup(undefined);
    watch.answer("lint", reported);
    assert.equal((await watch.cycle({ changed: [a] })).status, 0);
    assert.deepEqual(log, [
      "load",
      "lint starts check-serve",
      'lint {"changed":["a.ts"]}',
    ]);
  } finally {
    await watch.session.close();
  }
}
