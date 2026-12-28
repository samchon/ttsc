import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { resolveBinary } from "ttsc/binary";

import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { openLinuxDirectoryObserver } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/openLinuxDirectoryObserver";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { syncLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/syncLinuxWatchHelper";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies each way in which the Linux helper can stop answering ends an
 * observer exactly once, and that a closed observer stays silent.
 *
 * An observer that hears no failure counts silence as proof. One that reports a
 * failure twice makes its owner poll and recompile twice.
 *
 * 1. Refuse the request of the root, of a child, and of both children of one
 *    directory.
 * 2. Create a directory with files, and require the files to be announced.
 * 3. Close the observer in the middle of an event, and use it afterwards.
 * 4. Break the request pipe during a synchronization, end a subscription twice and
 *    subscribe without any helper.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer, the subscription and the synchronization run whole over a supplied helper process and a real directory.
 * @evidence contracts/testing.md#independent-expectations The caller has to learn about a lost watch, and one loss is one report. A helper without a request pipe can answer nothing, so its synchronization proves nothing.
 * @evidence contracts/testing.md#distinguishing-cases The refusal meets the root, one child or two, before and after a close. A second child and a second ending show that the first report was the only one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers the Linux path on every system. The process is supplied, and the holder of the process is restored.
 */
export async function test_linux_observer_ends_once_when_its_helper_breaks(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-linux-breaks-"),
  );
  TestProject.writeFiles(root, { "one/a.ts": "", "two/b.ts": "" });
  const at = (...names: string[]): string => path.join(root, ...names);
  const turn = async (): Promise<void> => {
    for (let count = 0; count < 5; ++count)
      await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const previous = LINUX_WATCH_HELPER.current;
  const native = resolveBinary();
  const refusedNative =
    native !== null && !LINUX_WATCH_HELPER.refused.has(native);
  const start = () => {
    const processes = supplyHelperProcess();
    LINUX_WATCH_HELPER.current = undefined;
    // A binary that ended before it answered is not started again.
    LINUX_WATCH_HELPER.refused.delete(BINARY);
    const helper = getLinuxWatchHelper({
      resolveBinary: () => BINARY,
      spawn: processes.spawn,
    });
    assert.ok(helper);
    const child = processes.children[0]!;
    return {
      child,
      helper,
      say: async (message: object) => {
        child.stdout.write(JSON.stringify(message) + "\n");
        await turn();
      },
      sent: (): { id: number; op: string; path?: string }[] =>
        String(child.stdin.read() ?? "")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
    };
  };
  const heard: [string, string | null][] = [];
  let errors = 0;
  const open = (
    admit: (directory: string) => boolean = () => true,
    filesystem?: Parameters<typeof openLinuxDirectoryObserver>[4],
  ) =>
    openLinuxDirectoryObserver(
      root,
      admit,
      (type, file) => heard.push([type, file]),
      () => (errors += 1),
      filesystem,
    );
  try {
    // The root cannot be watched at all, so its caller gets the error.
    const silent = start();
    silent.child.stdin.destroy();
    assert.throws(() => open(), /the Linux watch helper cannot watch/);
    assert.equal(silent.helper.subscriptions.size, 0);
    assert.equal(silent.helper.pending, 0);
    assert.equal(errors, 0);

    // Both children are refused after the root is live.
    const broken = start();
    const observer = open();
    broken.child.stdin.destroy();
    await broken.say({ id: 1, ready: true });
    assert.equal(await observer.ready, false);
    assert.equal(errors, 1, "two refused children are one loss");
    observer.track(at("one", "a.ts"));
    observer.prune();
    assert.equal(errors, 1, "a lost observer takes no more work");
    observer.close();

    // One child is refused while a file below it is asked for.
    errors = 0;
    const partial = start();
    const narrow = open(() => false);
    await partial.say({ id: 1, ready: true });
    assert.equal(await narrow.ready, true);
    narrow.track(path.join(path.dirname(root), "outside.ts"));
    assert.deepEqual(
      partial.sent().map((request) => request.path),
      [root],
      "a file outside the root is not watched",
    );
    partial.child.stdin.destroy();
    narrow.track(at("one", "a.ts"));
    assert.equal(errors, 1);
    narrow.close();

    // A new directory can hold files before its watch is live.
    errors = 0;
    const growing = start();
    const complete = open((directory) => directory === at("three"));
    await growing.say({ id: 1, ready: true });
    assert.equal(await complete.ready, true);
    TestProject.writeFiles(root, { "three/early.ts": "" });
    await growing.say({ id: 1, name: "three", type: "rename" });
    await growing.say({ id: 2, ready: true });
    assert.deepEqual(heard.splice(0), [
      ["rename", "three"],
      ["rename", path.join("three", "early.ts")],
    ]);
    complete.close();
    complete.track(at("one", "a.ts"));
    assert.equal(growing.helper.subscriptions.size, 0);

    // The host closes the observer while an event is being read.
    const closing = start();
    const interrupted = open(() => false, {
      lstat: () => {
        interrupted.close();
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      },
      readdir: () => [],
      stat: () => undefined,
    });
    await closing.say({ id: 1, ready: true });
    await closing.say({ id: 1, name: "one", type: "rename" });
    assert.equal(errors, 0, "a closed observer reports no loss");
    heard.length = 0;

    // The end of the process and the failed write tell the same loss.
    const lost = start();
    const answers: boolean[] = [];
    Object.assign(lost.child.stdin, {
      write: () => {
        lost.child.emit("exit", 1, null);
        throw new Error("EPIPE");
      },
    });
    assert.equal(
      await syncLinuxWatchHelper(lost.helper, (held) => answers.push(held)),
      false,
    );
    assert.deepEqual(answers, [false], "one synchronization has one answer");
    assert.equal(lost.helper.pending, 0);

    const twice = start();
    const single = subscribeLinuxDirectoryWatch(
      root,
      () => undefined,
      () => (errors += 1),
    );
    const subscription = twice.helper.subscriptions.get(1)!;
    subscription.ready(true);
    subscription.ready(false);
    assert.equal(await single.ready, true, "the first answer stands");
    subscription.end();
    subscription.end();
    assert.equal(errors, 1, "a subscription ends once");
    single.close();

    // A system without the helper has no watch to offer.
    LINUX_WATCH_HELPER.current = undefined;
    if (native !== null) LINUX_WATCH_HELPER.refused.add(native);
    assert.throws(
      () =>
        subscribeLinuxDirectoryWatch(
          root,
          () => undefined,
          () => undefined,
        ),
      /no Linux watch helper can watch/,
    );
  } finally {
    LINUX_WATCH_HELPER.current = previous;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
    if (refusedNative) LINUX_WATCH_HELPER.refused.delete(native);
  }
}

const BINARY = "/supplied/ttsc-linux-breaks";
