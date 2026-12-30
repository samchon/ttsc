import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watcher the system ended is reported and opened again, and that no
 * build misses what was written while nothing listened (#3218,
 * samchon/ttsc#2991).
 *
 * While a watch is missing, every input is compared before a build starts. The
 * build is then told of each change by name and keeps its Program
 * (samchon/ttsc#3905). Without the comparison it would keep an old output, and
 * one told only of a delegated project would repeat the old result.
 *
 * 1. End the watcher of the sources: the cause is printed and nothing is built.
 *    The next edit builds with a list that a comparison completed.
 * 2. End it and write a source unheard: that source is built, and the watcher
 *    opened again hears its next edit. The edit after that builds without a
 *    comparison (samchon/ttsc#3642).
 * 3. End it twice without an event between: it stays closed for the moment. A
 *    delegated project then starts a build, once alone and once after a source
 *    was written unheard. The first stays a delegated one, and the second names
 *    the source. The watcher hears again after each. The unit of ended watches
 *    opens them without a build (samchon/ttsc#3803).
 * 4. End it once more and let the last build that is compared fail: the next one
 *    selects the execution again, and the one after that is ordinary.
 * 5. End it twice and write the config unheard: the build that a delegated project
 *    starts selects the execution again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records, the comparisons and the printed errors are observed.
 * @evidence contracts/testing.md#independent-expectations The unit writes each file itself, so it knows which name a complete list has to hold. Nothing announces the unheard ones.
 * @evidence contracts/testing.md#distinguishing-cases The ended watch hears the sources alone, or the whole project with its config. Both layouts see a heard edit, an unheard source, an unheard config and a delegated change alone. A loop that trusted its list without comparing would leave out the unheard files, and one that kept its loss would compare again after the watch stands.
 * @evidence contracts/testing.md#execution-ownership The unit owns both temporary projects and supplies events, builds and signals. No process, thread or native watcher starts.
 */
export async function test_watch_loop_opens_a_watcher_the_system_ended_again(): Promise<void> {
  const [separate, shared] = await AuthoredWatchLoop.projects(2);
  await recover(separate!, "linux");
  await recover(shared!, "win32");
}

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
  const location = platform === "win32" ? "." : "src";
  const named = (file: string) => ({ changed: [at(file)], complete: true });
  let count = 1;
  /** Edit a source that the watch hears, and tell whether it was compared. */
  const edit = async (file: string, compared: boolean): Promise<void> => {
    const before = watch.comparisons();
    watch.edit(file);
    assert.equal(await watch.settle(), ++count);
    assert.deepEqual(
      builds.splice(0),
      [named(file)],
      `${platform}: a build after a watch error was not told of every change`,
    );
    assert.equal(
      watch.comparisons() !== before,
      compared,
      compared
        ? `${platform}: a list was trusted while a watch was missing`
        : `${platform}: a watch that was opened again kept its loss`,
    );
  };
  /** End the watch and the one opened in its place, which stays closed. */
  const close = async (): Promise<void> => {
    for (const _ of [1, 2]) {
      watch.fail(new Error("ended"));
      assert.equal(await watch.settle(), count);
    }
    assert.throws(() => watch.deliver(at("main.ts"), "change"), /observes/);
  };
  try {
    assert.equal(await watch.settle(), count);
    builds.length = 0;

    // 1.
    watch.fail(new Error("too many files"));
    assert.equal(await watch.settle(), count);
    assert.deepEqual(watch.errors.splice(0), [
      `[ttsc] watch error on ${location}: too many files\n`,
    ]);
    await edit("main.ts", true);

    // 2.
    watch.fail(new Error("ended"));
    fs.writeFileSync(at("peer.ts"), "export const silent = 1;\n");
    assert.equal(await watch.settle(), ++count);
    assert.deepEqual(builds.splice(0), [named("peer.ts")], platform);
    await edit("peer.ts", true);
    await edit("peer.ts", false);

    // 3.
    for (const [silent, told] of [
      [undefined, { delegated: true }],
      ["peer.ts", named("peer.ts")],
    ] as const) {
      await close();
      if (silent !== undefined)
        fs.writeFileSync(at(silent), "export const silent = 22;\n");
      watch.delegate.onChange();
      assert.equal(await watch.settle(), ++count);
      assert.deepEqual(builds.splice(0), [told], platform);
      await edit("main.ts", true);
      await edit("main.ts", false);
    }

    // 4.
    watch.fail(new Error("ended"));
    assert.equal(await watch.settle(), count);
    await edit("main.ts", true);
    watch.next(() => {
      throw new Error("the build ended early");
    });
    await edit("main.ts", true);
    watch.edit("main.ts");
    assert.equal(await watch.settle(), ++count);
    assert.deepEqual(
      builds.splice(0),
      [{ reload: true }],
      `${platform}: a build that failed took its changes with it`,
    );
    await edit("main.ts", false);

    // 5.
    await close();
    const text = fs.readFileSync(watch.config, "utf8");
    fs.writeFileSync(watch.config, text.replace("{", "{ "));
    watch.delegate.onChange();
    assert.ok((await watch.settle()) > count);
    assert.deepEqual(
      builds[0],
      { reload: true },
      `${platform}: a config written unheard kept the old execution`,
    );

    // One line for step 2, two for the two rounds of step 3, one for step 4 and
    // one for step 5. `close` ends the watch twice, and an equal loss is told
    // only once until a refresh begins (samchon/ttsc#3803).
    const ended = `[ttsc] watch error on ${location}: ended\n`;
    assert.deepEqual(watch.errors.splice(0), Array(5).fill(ended));
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);
}
