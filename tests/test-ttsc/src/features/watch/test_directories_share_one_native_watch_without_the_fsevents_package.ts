import assert from "node:assert/strict";
import path from "node:path";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { RecursiveFsWatchBinding } from "../../../../../packages/ttsc/src/launcher/internal/watch/RecursiveFsWatchBinding";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { FakeRecursiveWatch } from "../../internal/FakeRecursiveWatch";

/**
 * Verifies the directory watches of macOS without the `fsevents` package share
 * the native watch of the outermost directory, and recover when it fails.
 *
 * Each directory had a native watch of its own. Opening one for a new directory
 * lost events of all the others, and none heard that a parent was removed
 * (samchon/ttsc#2962).
 *
 * 1. Watch a project and a directory below it, then a new directory: one native
 *    watch serves all three, and the new one moves nothing.
 * 2. Create a file in the new directory: its watch and the project's hear it.
 * 3. Remove the parent of both directories: each of their watches hears the name
 *    of its own directory.
 * 4. End the native watch with an error: every watch hears it once. Each opens its
 *    directory again from there, and a second native watch serves them.
 * 5. Close the watches that failed and deliver an event on the ended native watch:
 *    the new watches stay open and hear nothing. The announced loss reaches
 *    each of them.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual registry and binding serve real subscriptions over an injected native watch, and what each one hears is compared.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes which directories an event concerns, and the injected watch counts what was opened and closed.
 * @evidence contracts/testing.md#distinguishing-cases A joined against a first directory, an entry against a removed parent, a failed against a new stream, and a watch closed after its stream failed.
 * @evidence contracts/testing.md#execution-ownership This source unit injects the native watch and ends the binding's own timer; it opens no OS watch.
 */
export const test_directories_share_one_native_watch_without_the_fsevents_package =
  (): void => {
    const root = path.resolve("fs-watch-streams");
    const lib = path.join(root, "src", "lib");
    const added = path.join(root, "src", "added");
    const native = new FakeRecursiveWatch();
    const registry = new FseventsStreams(
      new RecursiveFsWatchBinding(native.watch, () => false),
    );
    let events: Array<[string, string, string | null]> = [];
    const heard = (action: () => void): typeof events => {
      events = [];
      action();
      return events;
    };
    const reopened: DirectoryWatcher[] = [];
    const open = (
      title: string,
      directory: string,
      again = false,
    ): DirectoryWatcher => {
      const watcher = registry.open(directory, directory === root, (...told) =>
        events.push([title, told[0], told[1]]),
      );
      watcher.on("error", (error) => {
        assert.equal(again, false, "a new watch does not fail");
        events.push([title, "error", error.message]);
        reopened.push(open(`${title} again`, directory, true));
      });
      return watcher;
    };

    // 1.
    const watches = [open("root", root), open("lib", lib)];
    assert.deepEqual(expireAllTimers(), [200]);
    watches.push(open("added", added));
    assert.deepEqual(
      native.opened.map(({ location }) => location),
      [root],
    );
    assert.deepEqual(expireAllTimers(), [], "a joined directory moves nothing");

    // 2.
    const { fail, listener } = native.opened[0]!;
    const file = path.join("src", "added", "new.ts");
    assert.deepEqual(
      heard(() => listener("rename", file)),
      [
        ["added", "rename", "new.ts"],
        ["root", "rename", file],
      ],
    );

    // 3.
    assert.deepEqual(
      heard(() => listener("rename", "src")),
      [
        ["root", "rename", "src"],
        ["lib", "rename", "lib"],
        ["added", "rename", "added"],
      ],
    );

    // 4.
    assert.deepEqual(
      heard(() => fail(new Error("too many open files"))),
      [
        ["root", "error", "too many open files"],
        ["lib", "error", "too many open files"],
        ["added", "error", "too many open files"],
      ],
    );
    assert.deepEqual(
      native.opened.map(({ location, closes }) => [location, closes]),
      [
        [root, 1],
        [root, 0],
      ],
    );

    // 5.
    for (const watch of watches) watch.close();
    assert.deepEqual(
      heard(() => listener("rename", file)),
      [],
    );
    assert.equal(native.opened[1]!.closes, 0);
    assert.deepEqual(
      heard(() => assert.deepEqual(expireAllTimers(), [200])),
      [
        ["root again", "rename", null],
        ["lib again", "rename", null],
        ["added again", "rename", null],
      ],
    );
    for (const watch of reopened) watch.close();
    assert.equal(native.opened[1]!.closes, 1);
    assert.deepEqual(expireAllTimers(), []);
  };
