import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watcher the system ended is reported and opened again, and that no
 * later build is told its changes are complete.
 *
 * What was written while nothing listened reaches no event. A build that takes
 * its list for complete would keep an old output of it.
 *
 * 1. End the watcher of the sources: the cause is printed and nothing is built.
 *    The next edit builds, without a claim to completeness.
 * 2. End it and write a source unheard: that source is built, and the watcher
 *    opened again hears its next edit.
 * 3. End it twice without an event between: it stays closed until the next build,
 *    and hears again after it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records and the printed errors are observed.
 * @evidence contracts/testing.md#independent-expectations Each change record is written beside its write, and the absent claim follows from the time nothing listened.
 * @evidence contracts/testing.md#distinguishing-cases An edit after the end, a write during it, and an end that repeats at once.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_opens_a_watcher_the_system_ended_again(): Promise<void> {
  const [project] = await AuthoredWatchLoop.projects(1);
  const watch = AuthoredWatchLoop.open(project!);
  const { at, builds } = watch;
  try {
    assert.equal(await watch.settle(), 1);
    builds.length = 0;

    // 1.
    watch.fail(new Error("too many files"));
    assert.equal(await watch.settle(), 1);
    assert.match(
      watch.errors.splice(0).join(""),
      /^\[ttsc\] watch error on \S+: too many files\n/,
    );
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual(builds.splice(0), [{ changed: [at("main.ts")] }]);

    // 2.
    watch.fail(new Error("ended"));
    fs.writeFileSync(at("peer.ts"), "export const silent = 1;\n");
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(builds.splice(0), [{ changed: [at("peer.ts")] }]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 4);
    assert.deepEqual(builds.splice(0), [{ changed: [at("peer.ts")] }]);

    // 3.
    for (const _ of [1, 2]) {
      watch.fail(new Error("ended"));
      assert.equal(await watch.settle(), 4);
    }
    assert.throws(() => watch.deliver(at("main.ts"), "change"), /observes/);
    watch.delegate.onChange();
    assert.equal(await watch.settle(), 5);
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 6);
    assert.deepEqual(builds.splice(0).at(-1), { changed: [at("main.ts")] });
    assert.equal(watch.errors.splice(0).length, 3);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
