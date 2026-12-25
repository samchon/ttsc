import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import path from "node:path";

import { LINUX_DIRECTORY_WATCHES } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_DIRECTORY_WATCHES";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import type { LinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LinuxWatchHelper";
import { routeLinuxWatchHelperLine } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/routeLinuxWatchHelperLine";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { syncLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/syncLinuxWatchHelper";

/**
 * Verifies a subscriber joining a shared Linux directory watch hears only the
 * events that follow its joining, as a watch of its own would
 * (samchon/ttsc#1486).
 *
 * Every directory watch of the process is one watch in the Linux watch helper,
 * shared by every observer of the directory. A subscriber that joined a live
 * watch was added to its listeners at once, so every event line the helper had
 * already written and Node had not yet read reached it too: a capture's tracker
 * opened right after an edit heard the rest of that edit as a change during its
 * compile, judged the capture unstable, and compiled the project again. A
 * joiner now hears nothing until the helper answers a sync sent when it joined,
 * and everything after that answer. The helper is scripted here, so the order
 * of every line is decided by the test on every platform.
 *
 * 1. Open a watch, answer it and deliver an event so its opener hears it at once,
 *    then join and assert one sync and no second watch, with an event written
 *    before the answer reaching only the opener.
 * 2. Route the sync answer and the next event together and assert both subscribers
 *    hear that event and the joiner is ready, then join a watch whose opening
 *    is unanswered and assert the joiner hears only what follows its own sync.
 * 3. Join once more and end the sync unanswered, and assert the joiner is not
 *    live, is told of the error once and hears nothing more while the others
 *    still do. Assert that a sync gives up after its own wait.
 * 4. Join two directories in one turn and assert one sync, whose answer opens both
 *    and whose loss fails both. Join in a later turn and assert a sync of its
 *    own.
 * 5. Close every subscriber and assert the watches are removed.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls subscribeLinuxDirectoryWatch and routeLinuxWatchHelperLine with a scripted helper; asserts one underlying watch, sync-gated joining, exact subscribers before/after sync, unanswered-join failure and final watch removal.
 * @evidence contracts/testing.md#independent-expectations A join cannot inherit events queued before its own sync acknowledgment. Explicit line ordering and literal subscriber lists specify the temporal contract independently of subscription state computation.
 * @evidence contracts/testing.md#distinguishing-cases Owns joining a ready and not-yet-ready watch, the first event in the sync turn, never-answered sync and closure. LINUX_WATCH_HELPER.current is restored; this case does not launch the Linux native helper.
 * @evidence contracts/testing.md#execution-ownership Unit test: calls the real subscribeLinuxDirectoryWatch and routeLinuxWatchHelperLine against a scripted LinuxWatchHelper whose stdin records the JSON requests, installed as LINUX_WATCH_HELPER.current and restored in finally. The test writes every helper line itself, so no Linux helper process or inotify watch runs. The wait of a sync without an answer is one supplied millisecond.
 */
export async function test_linux_watch_join_hears_only_what_follows_it(): Promise<void> {
  const previous = LINUX_WATCH_HELPER.current;
  const sent: { id: number; op: string; path?: string }[] = [];
  const quiet = { ref: () => undefined, unref: () => undefined };
  const helper: LinuxWatchHelper = {
    answered: false,
    child: {
      ...quiet,
      stdin: {
        destroyed: false,
        writable: true,
        write: (line: string) => {
          sent.push(JSON.parse(line) as (typeof sent)[number]);
          return true;
        },
      },
      stdout: quiet,
    } as unknown as ChildProcess,
    nextId: 1,
    pending: 0,
    subscriptions: new Map(),
    syncs: new Map(),
  };
  const route = (line: object): void =>
    routeLinuxWatchHelperLine(helper, JSON.stringify(line));
  const heard: string[] = [];
  const errors: string[] = [];
  const subscriptions: { close(): void }[] = [];
  const subscribe = (name: string, directory: string) => {
    const subscription = subscribeLinuxDirectoryWatch(
      directory,
      (eventType, filename) => heard.push(`${name} ${eventType} ${filename}`),
      () => errors.push(name),
    );
    subscriptions.push(subscription);
    return subscription;
  };
  const source = path.resolve("/scripted/join/src");
  const types = path.resolve("/scripted/join/types");
  LINUX_WATCH_HELPER.current = helper;
  try {
    // 1. The opener hears from the helper's answer on.
    const opener = subscribe("opener", source);
    assert.deepEqual(sent.splice(0), [{ id: 1, op: "add", path: source }]);
    route({ id: 1, ready: true });
    assert.equal(await opener.ready, true);
    route({ id: 1, name: "a.ts", type: "change" });
    assert.deepEqual(heard.splice(0), ["opener change a.ts"]);

    // A joiner does not hear the tail written before it joined.
    const joiner = subscribe("joiner", source);
    assert.deepEqual(sent.splice(0), [{ id: 2, op: "sync" }]);
    route({ id: 1, name: "b.ts", type: "change" });
    assert.deepEqual(heard.splice(0), ["opener change b.ts"]);

    // 2. It hears the very next line after the answer.
    route({ id: 2, synced: true });
    route({ id: 1, name: "c.ts", type: "rename" });
    assert.deepEqual(heard.splice(0), [
      "opener rename c.ts",
      "joiner rename c.ts",
    ]);
    assert.equal(await joiner.ready, true);

    // Joining a watch that is not live yet waits for the join's own sync.
    const early = subscribe("early", types);
    const late = subscribe("late", types);
    assert.deepEqual(sent.splice(0), [
      { id: 3, op: "add", path: types },
      { id: 4, op: "sync" },
    ]);
    route({ id: 3, ready: true });
    route({ id: 3, name: "global.d.ts", type: "change" });
    assert.deepEqual(heard.splice(0), ["early change global.d.ts"]);
    route({ id: 4, synced: true });
    route({ id: 3, name: "extra.d.ts", type: "rename" });
    assert.deepEqual(heard.splice(0), [
      "early rename extra.d.ts",
      "late rename extra.d.ts",
    ]);
    assert.deepEqual([await early.ready, await late.ready], [true, true]);

    // 3. A join the helper never answers is not live.
    const unanswered = subscribe("unanswered", source);
    assert.deepEqual(sent.splice(0), [{ id: 5, op: "sync" }]);
    helper.syncs.get(5)!(false);
    assert.equal(await unanswered.ready, false);
    assert.deepEqual(errors, ["unanswered"], "told once, alone");
    const answers: boolean[] = [];
    assert.equal(
      await syncLinuxWatchHelper(helper, (held) => answers.push(held), 1),
      false,
      "a helper that stopped answering proves nothing",
    );
    assert.deepEqual(sent.splice(0), [{ id: 6, op: "sync" }]);
    route({ id: 6, synced: true });
    assert.deepEqual(answers, [false], "a late answer changes no verdict");
    assert.equal(helper.syncs.size + helper.pending, 0);
    route({ id: 1, name: "d.ts", type: "change" });
    assert.deepEqual(heard.splice(0), [
      "opener change d.ts",
      "joiner change d.ts",
    ]);

    // 4. The joiners of one turn share a sync, and a later one sends its own.
    const pair = [subscribe("first", source), subscribe("second", types)];
    assert.deepEqual(sent.splice(0), [{ id: 7, op: "sync" }]);
    route({ id: 1, name: "e.ts", type: "change" });
    assert.deepEqual(heard.splice(0), [
      "opener change e.ts",
      "joiner change e.ts",
    ]);
    route({ id: 7, synced: true });
    route({ id: 1, name: "f.ts", type: "change" });
    route({ id: 3, name: "g.d.ts", type: "change" });
    assert.deepEqual(heard.splice(0), [
      "opener change f.ts",
      "joiner change f.ts",
      "first change f.ts",
      "early change g.d.ts",
      "late change g.d.ts",
      "second change g.d.ts",
    ]);
    assert.deepEqual(await Promise.all(pair.map((each) => each.ready)), [
      true,
      true,
    ]);
    const later = subscribe("later", source);
    assert.deepEqual(sent.splice(0), [{ id: 8, op: "sync" }]);
    route({ id: 8, synced: true });
    assert.equal(await later.ready, true);
    for (const subscription of [...pair, later]) subscription.close();
    const lost = [subscribe("lost", source), subscribe("gone", types)];
    assert.deepEqual(sent.splice(0), [{ id: 9, op: "sync" }]);
    helper.syncs.get(9)!(false);
    assert.deepEqual(await Promise.all(lost.map((each) => each.ready)), [
      false,
      false,
    ]);
    assert.deepEqual(errors, ["unanswered", "lost", "gone"]);

    // 5. The last subscriber of a directory takes its watch along.
    for (const subscription of [opener, joiner, early, late, unanswered]) {
      subscription.close();
    }
    assert.deepEqual(sent.splice(0), [
      { id: 1, op: "remove" },
      { id: 3, op: "remove" },
    ]);
    assert.equal(LINUX_DIRECTORY_WATCHES.has(source), false);
    assert.equal(LINUX_DIRECTORY_WATCHES.has(types), false);
  } finally {
    for (const subscription of subscriptions) subscription.close();
    LINUX_WATCH_HELPER.current = previous;
  }
}
