import assert from "node:assert/strict";

import { scheduleWatchBuild } from "../../../../../packages/ttsc/src/launcher/internal/watch/scheduleWatchBuild";

/**
 * Verifies later edits keep the first scheduled build to prevent starvation.
 *
 * 1. Schedule a build and deliver more edits before it starts, some of which
 *    waited during a build themselves.
 * 2. Check that every edit shares the first timer, which was started once, with
 *    the whole wait and the build itself.
 * 3. Schedule batches that waited during a build for none, a part, all and more
 *    than all of the wait: each starts once the rest is over.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher scheduling operation receives a burst and starts the timers of the case, which record what they were asked for.
 * @evidence contracts/testing.md#independent-expectations Issue #2117 requires keeping the first timer, and the documented wait is 60 ms from the first edit.
 * @evidence contracts/testing.md#distinguishing-cases Idle edits share a timer. Batches that waited nothing, a part, the entire interval and longer differ in the rest. The resident change tests cover batch contents.
 * @evidence contracts/testing.md#execution-ownership In-process unit; the timer is a function of the case, so no time passes and no global changes.
 */
export const test_watch_build_keeps_the_first_timer_during_continuous_edits =
  (): void => {
    const start = (): void => assert.fail("only a timer starts a build");
    const started: [() => void, number][] = [];
    const delay = (callback: () => void, milliseconds: number) => {
      started.push([callback, milliseconds]);
      return { batch: started.length } as unknown as NodeJS.Timeout;
    };

    const first = scheduleWatchBuild(null, start, undefined, delay);
    for (const elapsed of [undefined, 0, 45, 90])
      assert.equal(scheduleWatchBuild(first, start, elapsed, delay), first);
    assert.deepEqual(started, [[start, 60]], "one timer for the burst");

    for (const [elapsed, rest] of [
      [0, 60],
      [45, 15],
      [60, 0],
      [90, 0],
    ] as const) {
      started.length = 0;
      scheduleWatchBuild(null, start, elapsed, delay);
      assert.deepEqual(started, [[start, rest]], `${elapsed} ms waited`);
    }
  };
