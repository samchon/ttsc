import assert from "node:assert/strict";
import { mock } from "node:test";

import { scheduleWatchBuild } from "../../../../../packages/ttsc/src/launcher/internal/watch/scheduleWatchBuild";

/**
 * Verifies later edits keep the first scheduled build to prevent starvation.
 *
 * 1. Schedule a build and deliver an edit in every millisecond of its wait.
 * 2. Check that every edit shares the first timer, and that one build starts at
 *    the end of the first edit's wait, no earlier and no later.
 * 3. Schedule batches that waited during a build for none, a part, all and more
 *    than all of the wait: each starts once the rest is over.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher scheduling operation receives a burst and runs its timer callback on a clock the case moves.
 * @evidence contracts/testing.md#independent-expectations Issue #2117 requires keeping the first timer, and the documented wait is 60 ms from the first edit. The case's own clock tells a replaced or refreshed timer by the millisecond.
 * @evidence contracts/testing.md#distinguishing-cases Idle edits share a timer. Batches that waited nothing, a part, the entire interval and longer differ in the rest. The resident change tests cover batch contents.
 * @evidence contracts/testing.md#execution-ownership The watch unit runner discovers this entry. It replaces Node's timers for its own duration and waits for no real time.
 */
export const test_watch_build_keeps_the_first_timer_during_continuous_edits =
  (): void => {
    let starts = 0;
    const start = (): void => {
      ++starts;
    };
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const first = scheduleWatchBuild(null, start);
      for (let edit = 0; edit < 59; ++edit) {
        mock.timers.tick(1);
        assert.equal(scheduleWatchBuild(first, start), first);
      }
      assert.equal(starts, 0);
      mock.timers.tick(1);
      assert.equal(starts, 1);
      mock.timers.tick(1_000);
      assert.equal(starts, 1, "one build for the burst");

      for (const [elapsed, rest] of [
        [0, 60],
        [45, 15],
        [60, 0],
        [90, 0],
      ] as const) {
        starts = 0;
        scheduleWatchBuild(null, start, elapsed);
        if (rest > 1) {
          mock.timers.tick(rest - 1);
          assert.equal(starts, 0, `${elapsed} ms waited`);
        }
        mock.timers.tick(1);
        assert.equal(starts, 1, `${elapsed} ms waited`);
      }
    } finally {
      mock.timers.reset();
    }
  };
