import assert from "node:assert/strict";

import { scheduleWatchBuild } from "../../../../../packages/ttsc/src/launcher/internal/watch/scheduleWatchBuild";

/**
 * Verifies later edits keep the first scheduled build to prevent starvation.
 *
 * 1. Schedule a build and deliver more edits before the timer can fire.
 * 2. Check that every edit shares the first timer and one build starts.
 * 3. Schedule a batch that already waited during the build and drain one timer
 *    turn.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher scheduling operation receives a burst in one turn and runs its real timer callback.
 * @evidence contracts/testing.md#independent-expectations Issue #2117 requires keeping the first timer. Identity detects replacement without a wall-clock threshold. It cannot detect an in-place timer refresh.
 * @evidence contracts/testing.md#distinguishing-cases Idle edits share a timer. A batch that waited the entire interval must run by the next zero-delay timer. The resident change tests cover batch contents.
 * @evidence contracts/testing.md#execution-ownership The watch unit runner discovers this entry. It uses Node timers without a compiler or filesystem watcher.
 */
export const test_watch_build_keeps_the_first_timer_during_continuous_edits =
  async (): Promise<void> => {
    let starts = 0;
    const start = (): void => {
      ++starts;
    };
    const first = scheduleWatchBuild(null, start);
    let pending = first;
    try {
      for (let edit = 0; edit < 300; ++edit) {
        pending = scheduleWatchBuild(pending, start);
        assert.equal(pending, first);
      }
      assert.equal(starts, 0);
      await new Promise<void>((resolve) => setTimeout(resolve, 60));
      assert.equal(starts, 1);
    } finally {
      clearTimeout(pending);
    }
    const followUp = scheduleWatchBuild(null, start, 60);
    try {
      assert.equal(starts, 1);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(starts, 2);
    } finally {
      clearTimeout(followUp);
    }
  };
