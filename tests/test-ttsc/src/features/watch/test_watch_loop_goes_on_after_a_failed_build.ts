import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watch goes on after a build that failed or threw, and loses no
 * change to it.
 *
 * A build that threw may have read nothing, so the changes it was told are not
 * built yet, and no list of paths tells which.
 *
 * 1. Fail a build: its diagnostics and the marker of a failure are printed.
 * 2. Let one throw: its message is printed in their place.
 * 3. Edit twice: the next build selects everything again, and the one after it is
 *    told of its edit alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records and the ordered output are observed.
 * @evidence contracts/testing.md#independent-expectations The printed text is the authored one of each build, and each change record is written beside its edit.
 * @evidence contracts/testing.md#distinguishing-cases A failing and a throwing build, and the first and the second edit after them.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_goes_on_after_a_failed_build(): Promise<void> {
  const [project] = await AuthoredWatchLoop.projects(1);
  const watch = AuthoredWatchLoop.open(project!);
  const { at, builds, output } = watch;
  try {
    assert.equal(await watch.settle(), 1);
    output.length = 0;

    // 1.
    watch.next(() => ({ status: 1, stdout: "main.ts: error\n" }));
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual(output.splice(0).slice(2), [
      "main.ts: error\n",
      "[ttsc] watch build failed\n",
    ]);

    // 2.
    watch.next(() => {
      throw new Error("the plugin does not build");
    });
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(output.splice(0).slice(2), [
      "the plugin does not build\n",
      "[ttsc] watch build failed\n",
    ]);

    // 3.
    builds.length = 0;
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 4);
    assert.deepEqual(builds.splice(0), [{ reload: true }]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 5);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("peer.ts")], complete: true },
    ]);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
