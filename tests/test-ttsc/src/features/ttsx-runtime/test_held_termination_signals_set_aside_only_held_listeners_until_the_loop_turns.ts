import assert from "node:assert/strict";

import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/system/process/HeldTerminationSignals";

/**
 * Verifies a blocking wait sets aside exactly the held termination listeners,
 * and gives them back only when the event loop turns.
 *
 * Node discards a signal it caught but had not dispatched when the last
 * listener of that signal goes, so listeners given back between two waits of
 * one blocked stretch would let the second wait drop a signal caught there.
 *
 * 1. Hold one listener, hold and release another inside a blocking wait, and
 *    install a foreign one: only the held ones are aside during the wait.
 * 2. After the wait and a later shared sleep, before the loop turns: the held
 *    listeners, and one held meanwhile, are still aside.
 * 3. Before a child wait of the same stretch: the held listeners are back, once,
 *    so an interrupt that ends the child reaches their cleanup.
 * 4. After the loop turns: still once, the released one stays gone, and the
 *    foreign one never moved.
 *
 * @evidence contracts/testing.md#behavioral-verification The production namespace runs its own wait, sleep and child wait; process.listeners is Node's own record of what a signal would reach.
 * @evidence contracts/testing.md#independent-expectations Which listeners a signal reaches follows from Node's listener list and from the hold and release calls the test made, not from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases Held, foreign, released and newly taken listeners, before a child wait and after the event loop turns, separate the removal and restoration rules.
 * @evidence contracts/testing.md#execution-ownership The test releases every hold and removes its foreign listener in finally; no process or file is created.
 */
export async function test_held_termination_signals_set_aside_only_held_listeners_until_the_loop_turns(): Promise<void> {
  const held = (): void => undefined;
  const foreign = (): void => undefined;
  const late = (): void => undefined;
  const fresh = (): void => undefined;
  const listening = (listener: () => void): boolean =>
    process.listeners("SIGINT").includes(listener);
  const release = HeldTerminationSignals.hold("SIGINT", held);
  const releaseLate = HeldTerminationSignals.hold("SIGINT", late);
  let releaseFresh: (() => void) | undefined;
  process.on("SIGINT", foreign);
  try {
    // 1. Only the held listeners are aside during the wait.
    const inside = HeldTerminationSignals.whileBlocked(() => {
      releaseLate();
      return process.listeners("SIGINT");
    });
    assert.equal(inside.includes(held), false);
    assert.equal(inside.includes(late), false);
    assert.equal(inside.includes(foreign), true);

    // 2. Still aside after the wait returned: the loop has not turned, and a
    //    signal caught now would be dropped by the next wait of the same
    //    stretch.
    assert.equal(listening(held), false);
    releaseFresh = HeldTerminationSignals.hold("SIGINT", fresh);
    assert.equal(listening(fresh), false);
    assert.equal(
      HeldTerminationSignals.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        1,
      ),
      "timed-out",
    );

    // 3. A child wait has them back, and only the held ones.
    const count = (listener: () => void): number =>
      process.listeners("SIGINT").filter((entry) => entry === listener).length;
    assert.deepEqual(
      HeldTerminationSignals.whileChildRuns(() =>
        [held, fresh, late, foreign].map(count),
      ),
      [1, 1, 0, 1],
    );

    // 4. The loop does not install them a second time, and returns them after a
    //    wait that no child follows.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([held, fresh, late, foreign].map(count), [1, 1, 0, 1]);
    HeldTerminationSignals.whileBlocked(() => undefined);
    assert.equal(listening(held), false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(listening(held), true);
    assert.equal(listening(fresh), true);
    assert.equal(listening(late), false);
    assert.equal(listening(foreign), true);
  } finally {
    release();
    releaseFresh?.();
    process.removeListener("SIGINT", foreign);
  }
  assert.equal(listening(held), false);
  assert.equal(listening(fresh), false);
}
