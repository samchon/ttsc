import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watch ends when the thread that listens for it dies, or when its
 * output can no longer be written.
 *
 * Without the thread no change arrives, and without its output nobody learns
 * what a build found. Either way a watch that stays does nothing for its user.
 *
 * 1. End the thread by an error and by an exit nobody asked for: the watch fails
 *    and prints the cause.
 * 2. Break an output whose reader is gone: the watch ends as a signal ends it,
 *    without a word and with the status of its last build.
 * 3. Break one for want of space: the watch fails and prints the cause, once,
 *    however often the stream reports it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology, its port and its shared thread's owner over a real project; the printed cause, the closed session and the exit status are observed.
 * @evidence contracts/testing.md#independent-expectations The causes are authored errors, and each status follows from whether the watch or its reader ended first.
 * @evidence contracts/testing.md#distinguishing-cases An error and an exit of the thread; two codes of a lost reader and one of a full disk, on each stream. A lost delegated watch, a failing close and the status after a failed build belong to test_watch_loop_answers_for_every_part_it_joins.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; events, builds and the thread are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_ends_with_its_thread_or_its_output(): Promise<void> {
  const projects = await AuthoredWatchLoop.projects(8);

  // 1.
  for (const [name, fail, message] of [
    [
      "an error",
      (watch) => watch.thread.emit("error", new Error("out of memory")),
      /^out of memory\n/,
    ],
    [
      "an exit",
      (watch) => watch.thread.emit("exit", 7),
      /^ttsc: watch topology worker exited with code 7\n/,
    ],
  ] as [string, (watch: AuthoredWatchLoop.Watch) => void, RegExp][]) {
    const watch = AuthoredWatchLoop.open(projects.shift()!);
    await watch.settle();
    fail(watch);
    await watch.ended;
    assert.equal(watch.host.exitCode, 2, name);
    assert.match(watch.errors.join(""), message, name);
    assert.deepEqual(watch.closed, ["session"], name);
    assert.deepEqual(watch.held(), [], name);
  }

  // 2 and 3. Output fails after its write returned, on the stream itself.
  for (const [code, status, told] of [
    ["EIO", 3, ""],
    ["EPIPE", 3, ""],
    ["ENOSPC", 2, "write ENOSPC\n"],
  ] as const)
    for (const stream of ["stdout", "stderr"] as const) {
      const watch = AuthoredWatchLoop.open(projects.shift()!);
      watch.next(() => ({ status: code === "ENOSPC" ? 0 : 3 }));
      await watch.settle();
      const failure = Object.assign(new Error(`write ${code}`), { code });
      const refuse = (): boolean => watch.host[stream].emit("error", failure);
      refuse();
      refuse();
      await watch.ended;
      const name = `${code} on ${stream}`;
      assert.equal(watch.host.exitCode, status, name);
      assert.equal(watch.errors.join(""), told, name);
      assert.deepEqual(watch.closed, ["session"], name);
      refuse();
      assert.equal(watch.errors.join(""), told, `${name}, after the end`);
    }
}
