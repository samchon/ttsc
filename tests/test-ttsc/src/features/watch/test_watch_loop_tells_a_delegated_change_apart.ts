import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a change of a delegated project alone is told as such, and one that
 * comes with an edit of the project itself is not.
 *
 * After a delegated change alone the project's own result stands, so a build
 * told so by mistake skips an edit.
 *
 * 1. Announce a change of a delegated project: one build is told of nothing else.
 * 2. While it runs, announce another one and edit a source: one more build is told
 *    of the source.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology and the real workspace watch over a real project; the builds it starts and their change records are observed.
 * @evidence contracts/testing.md#independent-expectations Both change records are written beside the changes that cause them.
 * @evidence contracts/testing.md#distinguishing-cases A delegated change alone, and one joined by an edit.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_tells_a_delegated_change_apart(): Promise<void> {
  const [project] = await AuthoredWatchLoop.projects(1);
  const watch = AuthoredWatchLoop.open(project!);
  try {
    assert.equal(await watch.settle(), 1);
    watch.builds.length = 0;
    // 2. Both arrive during a build. Outside one, a machine that stalls between
    // them would rightly build each.
    watch.next(() => {
      watch.delegate.onChange();
      watch.edit("main.ts");
      return {};
    });
    // 1.
    watch.delegate.onChange();
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(watch.builds, [
      { delegated: true },
      { changed: [watch.at("main.ts")], complete: true },
    ]);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
