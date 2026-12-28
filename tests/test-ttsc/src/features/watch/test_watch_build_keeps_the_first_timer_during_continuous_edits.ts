import assert from "node:assert/strict";

import { WatchBatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchBatch";

/**
 * Verifies later edits never restart the wait of a batch, and that only edits
 * in its last 20 ms prolong it, up to a limit.
 *
 * 1. Open batches that waited during a build for none, a part, all and more than
 *    all of the 60 ms, and one that waited all but 5 ms.
 * 2. Hear edits before the last step, during it and during its delivery.
 * 3. Hear one in every step: the batch ends about 1000 ms after it began, and the
 *    next one has its own steps.
 * 4. Count time spent behind a build toward the limit. Close a waiting batch.
 *
 * @evidence contracts/testing.md#behavioral-verification The batch itself starts the timers of the case, which record what they were asked for, and the case runs them.
 * @evidence contracts/testing.md#independent-expectations Issue #2117 requires that edits cannot starve a build. Issue #3443 states the 60 ms and the steps of 20 ms, and issue #4054 the limit of 1000 ms.
 * @evidence contracts/testing.md#distinguishing-cases A late arrival during the timer or delivery extends the wait. Delays of 980, 990 and 1000 ms leave 20, 10 and zero milliseconds respectively. The first timer fires at 995 or 1010 ms with five or zero milliseconds left to schedule. A late reply also counts toward the deadline. A new batch has its own allowance.
 * @evidence contracts/testing.md#execution-ownership In-process unit; the timer is a function of the case, so no time passes and no global changes.
 */
export const test_watch_build_keeps_the_first_timer_during_continuous_edits =
  (): void => {
    const waits: number[] = [];
    let due: (() => void) | undefined;
    let deliveries = 0;
    let clock = 0;
    const batch = new WatchBatch(
      () => ++deliveries,
      (start, milliseconds) => {
        assert.equal(due, undefined, "one timer at a time");
        waits.push(milliseconds);
        due = start;
        return setTimeout(() => {}, 0);
      },
      () => clock,
    );
    const expire = (late = 0): void => {
      clock += waits.at(-1)! + late;
      const start = due!;
      due = undefined;
      start();
    };
    const open = (elapsed: number): void => {
      waits.length = deliveries = 0;
      batch.start(elapsed);
      assert.equal(batch.open, true);
    };

    for (const [elapsed, expected] of [
      [0, [40, 20]],
      [30, [10, 20]],
      [45, [15]],
      [55, [5]],
      [60, [0]],
      [90, [0]],
    ] as const) {
      open(elapsed);
      for (const _ of expected) expire();
      assert.deepEqual(waits, expected, `${elapsed} ms waited`);
      assert.equal(deliveries, 1);
      assert.equal(batch.complete(), true);
      assert.equal(batch.open, false);
    }

    // Before the last step, during it and during the delivery.
    open(0);
    batch.hear();
    expire();
    batch.hear();
    expire();
    assert.equal(batch.complete(), false);
    assert.equal(batch.open, true);
    expire();
    batch.hear();
    assert.equal(batch.complete(), false);
    expire();
    assert.equal(batch.complete(), true);
    assert.deepEqual(waits, [40, 20, 20, 20]);
    assert.equal(deliveries, 3);

    for (const [elapsed, remaining] of [
      [0, 1000],
      [980, 20],
      [990, 10],
      [1000, 0],
      [1210, 0],
      [0, 1000],
    ] as const) {
      open(elapsed);
      if (elapsed === 0) expire();
      do {
        batch.hear();
        expire();
      } while (!batch.complete());
      assert.equal(
        waits.reduce((sum, wait) => sum + wait),
        remaining,
        `endless batch after ${elapsed} ms behind a build`,
      );
    }

    // The first timer arrives at 995 ms. A queued change at the end of
    // the five remaining milliseconds cannot extend the wait.
    open(0);
    expire(955);
    batch.hear();
    expire();
    assert.equal(batch.complete(), true);
    assert.deepEqual(waits, [40, 5]);

    // The first timer has already yielded and exhausted the budget.
    open(0);
    expire(970);
    assert.equal(deliveries, 1);
    assert.equal(batch.open, true);
    batch.hear();
    assert.equal(batch.complete(), true);
    assert.deepEqual(waits, [40]);

    // Notification delivery runs across the deadline.
    open(0);
    expire();
    expire();
    clock += 950;
    batch.hear();
    assert.equal(batch.complete(), true);
    assert.deepEqual(waits, [40, 20]);

    open(0);
    batch.close();
    assert.equal(batch.open, false);
  };
