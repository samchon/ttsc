import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { openRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openRecursiveWatch";
import { LINUX_DIRECTORY_WATCHES } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_DIRECTORY_WATCHES";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import type { LinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LinuxWatchHelper";
import { routeLinuxWatchHelperLine } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/routeLinuxWatchHelperLine";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { syncLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/syncLinuxWatchHelper";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Linux queue loss withdraws coverage even when a missing input
 * stays absent through the first recheck (#3351).
 *
 * 1. Acknowledge the root and distinguish its readiness recheck from loss.
 * 2. Lose a directory creation during a join, an opening and a drain.
 *    Require one terminal error per owner and reject late replies.
 * 3. Reopen in the same turn and receive a nested edit. Lose coverage again
 *    after a sync reply and check every removal and helper reference.
 * 4. Replace a watch inside a loss callback. Exclude both a detached
 *    listener and the new watch from the old delivery.
 *
 * @evidence contracts/testing.md#behavioral-verification Routes helper lines through shared subscriptions and the recursive observer. Checks callbacks, readiness, drains and actual add and remove requests.
 * @evidence contracts/testing.md#independent-expectations The root watch cannot observe a file inside an unwatched child. Only a fresh enumeration finds it. The scripted order specifies which consumers were live and which requests could not prove coverage.
 * @evidence contracts/testing.md#distinguishing-cases The initial unnamed recheck keeps coverage. Loss also produces an unnamed mutation but retires active and pending watches. Late replies, a pending drain and a new same-turn join distinguish request lifetimes.
 * @evidence contracts/testing.md#execution-ownership This unit supplies all helper lines and restores the helper in finally. It uses a temporary tree without starting a child or requiring kernel queue exhaustion.
 */
export async function test_linux_watch_overflow_retires_coverage(): Promise<void> {
  const root = path.resolve(TestProject.tmpdir("ttsc-watch-overflow-"));
  const sub = path.join(root, "sub");
  const previous = LINUX_WATCH_HELPER.current;
  const references: string[] = [];
  const sent: { id: number; op: string; path?: string }[] = [];
  const helper: LinuxWatchHelper = {
    answered: false,
    child: {
      ref: () => references.push("ref"),
      unref: () => references.push("unref"),
      stdin: {
        destroyed: false,
        writable: true,
        write: (line: string) => {
          sent.push(JSON.parse(line));
          return true;
        },
      },
      stdout: null,
    } as unknown as ChildProcess,
    nextId: 1,
    pending: 0,
    subscriptions: new Map(),
    syncs: new Map(),
  };
  const route = (line: object): void =>
    routeLinuxWatchHelperLine(helper, JSON.stringify(line));
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const handles: { close(): void }[] = [];
  const errors: string[] = [];
  const heard: [string, string | null][] = [];
  const listen = (type: string, file: string | null): void => {
    heard.push([type, file]);
  };
  const observe = (name: string): void => {
    handles.push(openRecursiveWatch(root, listen, () => errors.push(name)));
  };
  const subscribe = (name: string, directory: string) => {
    const handle = subscribeLinuxDirectoryWatch(directory, listen, () =>
      errors.push(name),
    );
    handles.push(handle);
    return handle.ready;
  };
  LINUX_WATCH_HELPER.current = helper;
  try {
    observe("first");
    assert.deepEqual(sent.splice(0), [{ id: 1, op: "add", path: root }]);
    route({ id: 1, ready: true });
    await turn();
    assert.deepEqual(heard.splice(0), [["rename", null]]);
    assert.equal(errors.length, 0);
    assert.deepEqual(references.splice(0), ["ref", "unref"]);

    fs.mkdirSync(sub);
    const joining = subscribe("joining", root);
    const opening = subscribe("opening", sub);
    const drain = syncLinuxWatchHelper(helper);
    assert.deepEqual(sent.splice(0), [
      { id: 2, op: "sync" },
      { id: 3, op: "add", path: sub },
      { id: 4, op: "sync" },
    ]);
    assert.equal(helper.pending, 3);
    route({ overflow: true });
    assert.deepEqual(
      errors.splice(0),
      ["first", "joining", "opening"],
      "overflow left a recursive observer live",
    );
    assert.deepEqual(heard.splice(0), [["rename", null]]);
    assert.deepEqual(sent.splice(0), [
      { id: 1, op: "remove" },
      { id: 3, op: "remove" },
    ]);
    assert.equal(helper.syncs.size + helper.pending, 0);
    assert.deepEqual(references.splice(0), ["ref", "unref"]);
    assert.equal(LINUX_DIRECTORY_WATCHES.has(root), false);
    assert.equal(LINUX_DIRECTORY_WATCHES.has(sub), false);

    observe("fresh");
    const join = subscribe("fresh join", root);
    assert.deepEqual(sent.splice(0), [
      { id: 5, op: "add", path: root },
      { id: 6, op: "sync" },
    ]);
    route({ id: 2, synced: true });
    route({ id: 3, ready: true });
    route({ id: 4, synced: true });
    assert.equal(helper.pending, 2);
    assert.deepEqual(await Promise.all([joining, opening, drain]), [
      false,
      false,
      false,
    ]);
    route({ id: 5, ready: true });
    route({ id: 6, synced: true });
    assert.equal(await join, true);
    assert.deepEqual(sent.splice(0), [{ id: 7, op: "add", path: sub }]);
    route({ id: 7, ready: true });
    await turn();
    assert.deepEqual(heard.splice(0), [["rename", null]]);
    route({ id: 7, type: "rename", name: "input.ts" });
    assert.deepEqual(heard.splice(0), [
      ["rename", path.join("sub", "input.ts")],
    ]);

    const late = subscribe("late", root);
    route({ id: 8, synced: true });
    route({ overflow: true });
    route({ overflow: true });
    assert.equal(await late, false);
    assert.deepEqual(errors.splice(0), ["fresh", "fresh join", "late"]);
    assert.deepEqual(heard.splice(0), [
      ["rename", null],
      ["rename", null],
      ["rename", null],
    ]);
    for (const handle of handles) handle.close();
    assert.deepEqual(sent, [
      { id: 8, op: "sync" },
      { id: 5, op: "remove" },
      { id: 7, op: "remove" },
    ]);
    assert.equal(helper.subscriptions.size + helper.syncs.size, 0);
    assert.equal(helper.pending, 0);
    assert.deepEqual(references, [
      "ref",
      "unref",
      "ref",
      "unref",
      "ref",
      "unref",
    ]);

    let replacement: Promise<boolean> | undefined;
    const original = subscribeLinuxDirectoryWatch(
      root,
      () => {
        detached.close();
        replacement = subscribe("replacement", root);
      },
      () => errors.push("original"),
    );
    handles.push(original);
    const detached = subscribeLinuxDirectoryWatch(root, listen, () =>
      errors.push("detached"),
    );
    handles.push(detached);
    route({ id: 9, ready: true });
    route({ id: 10, synced: true });
    assert.equal(await detached.ready, true);
    route({ overflow: true });
    assert.deepEqual(errors, ["original"]);
    assert.deepEqual(heard, []);
    route({ id: 11, ready: true });
    assert.equal(await replacement, true);
    route({ id: 11, type: "change", name: "next.ts" });
    assert.deepEqual(heard, [["change", "next.ts"]]);
    assert.equal(helper.pending, 0);
  } finally {
    for (const handle of handles) handle.close();
    for (const release of [...helper.syncs.values()]) release(false);
    LINUX_WATCH_HELPER.current = previous;
  }
}
