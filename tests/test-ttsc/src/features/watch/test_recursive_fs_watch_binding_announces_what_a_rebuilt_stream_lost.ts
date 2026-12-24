import assert from "node:assert/strict";
import path from "node:path";

import { RecursiveFsWatchBinding } from "../../../../../packages/ttsc/src/launcher/internal/watch/RecursiveFsWatchBinding";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { FakeRecursiveWatch } from "../../internal/FakeRecursiveWatch";

/**
 * Verifies the macOS watch without the `fsevents` package passes each event of
 * `fs.watch` on and announces the events it can have lost.
 *
 * Node builds one native stream for all directory watches of a thread, and
 * builds it anew whenever one opens or closes. Events in between reached
 * nobody, so a file created at that moment started no build
 * (samchon/ttsc#2962).
 *
 * 1. Open two trees: each opens one recursive native watch, and both are told of a
 *    possible loss once.
 * 2. Deliver an edit, a rename and an event without a name: the flags and the
 *    absolute path of each arrive.
 * 3. Deliver an event with the name of the tree itself, first without and then
 *    with an entry of that name: the entry is named only where it stands.
 * 4. Stop one tree twice: it closes once, and only the other tree is told.
 * 5. Stop the other one: nothing is left to tell.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual binding opens injected native watches, and the whole order of calls to each handler is compared.
 * @evidence contracts/testing.md#independent-expectations The flags are the literal ones CoreServices documents, and the paths are joined from the authored names.
 * @evidence contracts/testing.md#distinguishing-cases Named against nameless events, an entry against the tree of the same name, an open tree against a stopped one, and one period for two opened trees. Without the notice nobody hears of the rebuilt stream.
 * @evidence contracts/testing.md#execution-ownership This source unit injects the native watch and the lookup, ends the binding's own timer and opens no OS watch.
 */
export const test_recursive_fs_watch_binding_announces_what_a_rebuilt_stream_lost =
  (): void => {
    const first = path.resolve("fs-watch-binding", "first");
    const second = path.resolve("fs-watch-binding", "second");
    const native = new FakeRecursiveWatch();
    let standing = false;
    const asked: string[] = [];
    const binding = new RecursiveFsWatchBinding(native.watch, (location) => {
      asked.push(location);
      return standing;
    });
    let events: Array<[string, number]> = [];
    const heard = (action: () => void): typeof events => {
      events = [];
      action();
      return events;
    };
    const open = (root: string): (() => void) =>
      binding.watch(
        root,
        (file, flags) => events.push([file, flags]),
        (error) => {
          throw error;
        },
      );

    // 1.
    const stopFirst = open(first);
    const stopSecond = open(second);
    assert.deepEqual(
      native.opened.map(({ location, options }) => [location, options]),
      [
        [first, { persistent: true, recursive: true }],
        [second, { persistent: true, recursive: true }],
      ],
    );
    assert.deepEqual(
      heard(() => assert.deepEqual(expireAllTimers(), [200])),
      [
        [first, 0x1],
        [second, 0x1],
      ],
    );
    assert.deepEqual(expireAllTimers(), []);

    // 2.
    const { listener } = native.opened[0]!;
    const nested = path.join("src", "main.ts");
    assert.deepEqual(
      heard(() => {
        listener("change", nested);
        listener("rename", nested);
        listener("change", null);
      }),
      [
        [path.join(first, nested), 0x1000],
        [path.join(first, nested), 0x800 | 0x20000],
        [first, 0x1],
      ],
    );
    assert.deepEqual(asked, [], "no entry has the name of its tree yet");

    // 3.
    const twin = path.join(first, "first");
    assert.deepEqual(
      heard(() => listener("rename", "first")),
      [[first, 0x800 | 0x20000]],
    );
    standing = true;
    assert.deepEqual(
      heard(() => listener("change", "first")),
      [
        [first, 0x1000],
        [twin, 0x1000],
      ],
    );
    assert.deepEqual(asked, [twin, twin]);

    // 4.
    stopFirst();
    stopFirst();
    assert.deepEqual(
      native.opened.map(({ closes }) => closes),
      [1, 0],
    );
    assert.deepEqual(
      heard(() => assert.deepEqual(expireAllTimers(), [200])),
      [[second, 0x1]],
    );

    // 5.
    open(first)();
    stopSecond();
    assert.deepEqual(
      native.opened.map(({ closes }) => closes),
      [1, 1, 1],
    );
    assert.deepEqual(expireAllTimers(), []);
  };
