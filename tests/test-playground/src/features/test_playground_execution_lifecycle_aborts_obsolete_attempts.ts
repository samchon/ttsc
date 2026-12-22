import assert from "node:assert/strict";

import { PlaygroundExecutionLifecycle } from "../../../../packages/playground/src/react/internal/PlaygroundExecutionLifecycle";

/**
 * Verifies every Execute supersession path shares one abort and stale-write
 * boundary.
 *
 * The shell uses this lifecycle for source changes, option changes, a newer
 * Execute, and unmount. Testing the state machine directly proves that an old
 * callback cannot commit after any of those invalidations.
 *
 * 1. Start an attempt, then start another and observe the first abort.
 * 2. Invalidate the current attempt and reject all of its later writes.
 * 3. Unmount with no attempt left, and report that nothing was aborted.
 *
 * @evidence contracts/testing.md#behavioral-verification PlaygroundExecutionLifecycle.begin supersedes the old attempt, and invalidate aborts current work.
 * @evidence contracts/testing.md#independent-expectations Literal current/false booleans and AbortError reason text independently establish lifecycle rights rather than inferring success from an emitted UI state.
 * @evidence contracts/testing.md#distinguishing-cases Newer Execute, source-change invalidation and unmount without active work distinguish cancellation from an idle lifecycle.
 * @evidence contracts/testing.md#execution-ownership This named unit directly exercises lifecycle attempt closures and AbortControllers in process; all state belongs to its local instance and no React/browser or compiler Worker is started.
 */
export const test_playground_execution_lifecycle_aborts_obsolete_attempts =
  (): void => {
    const lifecycle = new PlaygroundExecutionLifecycle();
    const first = lifecycle.begin();
    assert.equal(first.isCurrent(), true);

    const second = lifecycle.begin();
    assert.equal(first.signal.aborted, true);
    assert.equal(first.isCurrent(), false);
    assert.equal(second.isCurrent(), true);
    assert.equal(first.signal.reason?.name, "AbortError");
    assert.match(first.signal.reason?.message, /newer Execute started/);

    assert.equal(lifecycle.invalidate("source changed"), true);
    assert.equal(second.signal.aborted, true);
    assert.equal(second.isCurrent(), false);
    assert.match(second.signal.reason?.message, /source changed/);

    assert.equal(lifecycle.invalidate("playground unmounted"), false);
    assert.match(second.signal.reason?.message, /source changed/);
  };
