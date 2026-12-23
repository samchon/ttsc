import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watch that only checks forbids its builds to emit, and any other
 * leaves that to the project.
 *
 * A check that emits writes into a project whose user asked for diagnostics.
 *
 * 1. Watch to check only: the build is told not to emit.
 * 2. Watch without that: the build is told nothing about emitting.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the request each build received is observed.
 * @evidence contracts/testing.md#independent-expectations What a build may write is what the authored command asked for.
 * @evidence contracts/testing.md#distinguishing-cases Both values of the one flag.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_tells_its_builds_to_check_only(): Promise<void> {
  const [checked, built] = await AuthoredWatchLoop.projects(2);
  for (const [root, checkOnly, emit] of [
    [checked!, true, false],
    [built!, false, undefined],
  ] as const) {
    const watch = AuthoredWatchLoop.open(root, [], checkOnly);
    try {
      await watch.settle();
      assert.deepEqual(watch.emits, [emit]);
    } finally {
      await watch.stop();
    }
  }
}
