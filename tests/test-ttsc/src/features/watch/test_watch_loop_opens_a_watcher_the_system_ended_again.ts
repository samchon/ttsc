import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watcher the system ended is reported and opened again, and that
 * the builds load the Program anew until one began with every watch open.
 * Losing a recursive watch that also covered tsconfig.json requires reselecting
 * the execution too (#3218).
 *
 * What was written while nothing listened reaches no event. A build that takes
 * its list for complete would keep an old output of it, and one told only of a
 * delegated project would repeat the old result (samchon/ttsc#2991).
 *
 * 1. End the watcher of the sources: the cause is printed and nothing is built.
 *    The next edit builds, without a claim to completeness.
 * 2. End it and write a source unheard: that source is built, and the watcher
 *    opened again hears its next edit. The edit after that builds as if nothing
 *    had failed (samchon/ttsc#3642).
 * 3. End it twice without an event between: it stays closed for the moment. The
 *    next build, which a delegated project starts, reads the root project too.
 *    It hears again after that build, and the second edit is an ordinary one.
 *    The unit of ended watches opens them without a build (samchon/ttsc#3803).
 * 4. End it once more and let the last build that has to read everything fail: the
 *    next one selects the execution again, and only the one after that is
 *    ordinary.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records and the printed errors are observed.
 * @evidence contracts/testing.md#independent-expectations Only the project root covers tsconfig.json. The reported directory and every later batch must agree with the expected coverage.
 * @evidence contracts/testing.md#distinguishing-cases Both directory layouts see an edit after failure, a silent write, repeated failures and a delegated change alone. After each repair, the first build loads everything and the second names its one edit, unless the first one failed.
 * @evidence contracts/testing.md#execution-ownership The unit owns both temporary projects and supplies events, builds and signals. No process, thread or native watcher starts.
 */
export async function test_watch_loop_opens_a_watcher_the_system_ended_again(): Promise<void> {
  const [separate, shared] = await AuthoredWatchLoop.projects(2);
  await recover(separate!, "linux");
  await recover(shared!, "win32");
}

const STILL_LOST = "a watch that was opened again kept its loss";

/** End the source watch alone or the recursive watch of the whole project. */
async function recover(
  project: string,
  platform: "linux" | "win32",
): Promise<void> {
  const watch = AuthoredWatchLoop.open(project, [], false, {
    platform,
    streams: () => false,
  });
  const { at, builds } = watch;
  const shared = platform === "win32";
  const location = shared ? "." : "src";
  const sourceChange = (file: string) =>
    shared ? { reload: true } : { changed: [at(file)], invalidate: true };
  const ordinary = (file: string) => ({ changed: [at(file)], complete: true });
  try {
    assert.equal(await watch.settle(), 1);
    builds.length = 0;

    // 1.
    watch.fail(new Error("too many files"));
    assert.equal(await watch.settle(), 1);
    assert.deepEqual(watch.errors.splice(0), [
      `[ttsc] watch error on ${location}: too many files\n`,
    ]);
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual(
      builds.splice(0),
      [sourceChange("main.ts")],
      shared ? "lost recursive configuration coverage" : "lost source coverage",
    );

    // 2.
    watch.fail(new Error("ended"));
    fs.writeFileSync(at("peer.ts"), "export const silent = 1;\n");
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(builds.splice(0), [sourceChange("peer.ts")]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 4);
    assert.deepEqual(builds.splice(0), [sourceChange("peer.ts")]);
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 5);
    assert.deepEqual(builds.splice(0), [ordinary("peer.ts")], STILL_LOST);

    // 3.
    for (const _ of [1, 2]) {
      watch.fail(new Error("ended"));
      assert.equal(await watch.settle(), 5);
    }
    assert.throws(() => watch.deliver(at("main.ts"), "change"), /observes/);
    watch.delegate.onChange();
    assert.equal(await watch.settle(), 6);
    for (const count of [7, 8]) {
      watch.edit("main.ts");
      assert.equal(await watch.settle(), count);
    }
    assert.deepEqual(
      builds.splice(0),
      [
        shared ? { reload: true } : { invalidate: true },
        sourceChange("main.ts"),
        ordinary("main.ts"),
      ],
      STILL_LOST,
    );

    // 4.
    watch.fail(new Error("ended"));
    assert.equal(await watch.settle(), 8);
    for (const count of [9, 10, 11, 12]) {
      if (count === 10)
        watch.next(() => {
          throw new Error("the build ended early");
        });
      watch.edit("main.ts");
      assert.equal(await watch.settle(), count);
    }
    assert.deepEqual(
      builds.splice(0),
      [
        sourceChange("main.ts"),
        sourceChange("main.ts"),
        { reload: true },
        ordinary("main.ts"),
      ],
      "a build that failed took the last whole load with it",
    );
    const ended = `[ttsc] watch error on ${location}: ended\n`;
    assert.deepEqual(watch.errors.splice(0), [ended, ended, ended, ended]);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
