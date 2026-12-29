import assert from "node:assert/strict";
import path from "node:path";

import {
  deliverWatchEvent,
  recordWatchers,
  watchHears,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a recorded watch hears what a native watch of its scope would.
 *
 * The watch units deliver their events through this one rule. A rule that
 * leaves an entry out makes the topology look deaf, and one that takes too much
 * in hides a missing watch. A name such as `..x` was taken for a way out of the
 * watched directory.
 *
 * 1. Ask a flat and a recursive watch of one directory about the directory, its
 *    entries, deeper entries and paths beside it.
 * 2. Deliver an event to both: each one that hears it gets the name relative to
 *    itself, and the directory's own event carries its own name.
 * 3. Open a watch while an event is delivered: it does not get that event.
 * 4. Close both watches: neither hears anything, and a delivery fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The real recorder and its delivery answer over authored registrations.
 * @evidence contracts/testing.md#independent-expectations What a flat and a recursive native watch report is written beside each path.
 * @evidence contracts/testing.md#distinguishing-cases A deep entry separates the two scopes, a name that begins with two dots separates a name from the parent component, and a sibling with a common prefix separates a component from a text prefix.
 * @evidence contracts/testing.md#execution-ownership The unit owns the recorded watches. It touches no file and opens no native watch.
 */
export function test_a_recorded_watch_hears_only_what_lies_in_its_scope(): void {
  const ledger = new TestFailureLedger();
  const root = path.resolve("watched");
  const recorded = recordWatchers(() => {
    throw new Error("no directory adapter is needed");
  });
  const heard: string[] = [];
  let reopened = false;
  recorded.openFileWatch(root, { recursive: false }, (event, name) => {
    heard.push(`flat ${event} ${name}`);
  });
  recorded.openFileWatch(root, { recursive: true }, (event, name) => {
    heard.push(`deep ${event} ${name}`);
    if (reopened) return;
    reopened = true;
    recorded.openFileWatch(root, { recursive: true }, () => {
      heard.push("a watch opened after the event");
    });
  });
  const [flat, deep] = recorded.watchers;

  // 1.
  const scopes: [entry: string, flat: boolean, deep: boolean][] = [
    ["", true, true],
    ["a.ts", true, true],
    ["..x", true, true],
    ["a/b.ts", false, true],
    ["..x/b.ts", false, true],
    ["a/..x", false, true],
    ["..", false, false],
    ["../beside.ts", false, false],
    ["../watched-too/a.ts", false, false],
  ];
  for (const [entry, inFlat, inDeep] of scopes)
    ledger.row(`scope of ${entry || "the directory"}`, () =>
      assert.deepEqual(
        [flat, deep].map((watcher) =>
          watchHears(watcher!, path.join(root, entry)),
        ),
        [inFlat, inDeep],
      ),
    );

  // 2-3.
  ledger.row("a delivered entry", () => {
    deliverWatchEvent(recorded.watchers, path.join(root, "a.ts"), "change");
    assert.deepEqual(heard.splice(0), ["flat change a.ts", "deep change a.ts"]);
  });
  recorded.watchers[2]?.close();
  ledger.row("a delivered deep entry", () => {
    const entry = path.join("..x", "b.ts");
    deliverWatchEvent(recorded.watchers, path.join(root, entry), "rename");
    assert.deepEqual(heard.splice(0), [`deep rename ${entry}`]);
  });
  ledger.row("the directory's own event", () => {
    deliverWatchEvent(recorded.watchers, root, "rename");
    assert.deepEqual(heard.splice(0), [
      "flat rename watched",
      "deep rename watched",
    ]);
  });

  // 4.
  for (const watcher of recorded.watchers) watcher.close();
  ledger.row("closed watches", () => {
    const entry = path.join(root, "a.ts");
    assert.deepEqual(
      recorded.watchers.map((watcher) => watchHears(watcher, entry)),
      [false, false, false],
    );
    assert.throws(
      () => deliverWatchEvent(recorded.watchers, entry, "change"),
      /no registered watcher observes/,
    );
  });
  ledger.throwIfFailed("a recorded watch has another scope than a native one");
}
