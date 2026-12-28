import assert from "node:assert/strict";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import { closeWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/closeWatchers";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorWatchHandles } from "../../internal/authorWatchHandles";

/**
 * Verifies the end of a watch owner closes every handle and lets none of them
 * report a failure any more (samchon/ttsc#3130).
 *
 * A handle leaves its set before it closes. A failure that the close itself
 * raises, or one that arrives later, then has no registration to speak for.
 *
 * 1. Close a watch that fails during its own close and once more after it: nothing
 *    is reported, and the watch that takes its key stays.
 * 2. Close two sets and a further cleanup, with a refusal in the first set and in
 *    the cleanup: every member is attempted, and both refusals are thrown.
 *
 * @evidence contracts/testing.md#behavioral-verification The real shutdown empties sets that the real reconciliation filled with the unit's handles.
 * @evidence contracts/testing.md#independent-expectations The authored handles count each close, and every error is an authored object.
 * @evidence contracts/testing.md#distinguishing-cases The failure arrives during the close and after its key has a successor. The refusals stand before and after healthy members.
 * @evidence contracts/testing.md#execution-ownership Each row owns its sets and handles. No native watch opens.
 */
export function test_a_closed_set_of_watches_reports_no_late_failure(): void {
  const ledger = new TestFailureLedger();
  ledger.row("a failure during and after the close", () => {
    const live = new Map<string, DirectoryWatcher>();
    const reports: unknown[] = [];
    const install = (watcher: DirectoryWatcher) =>
      syncWatchers(
        live,
        new Map([["place", "place"]]),
        () => watcher,
        (_location, error) => reports.push(error),
      );
    let fail!: (error: Error) => void;
    let closed = 0;
    assert.ok(
      install({
        close: () => {
          closed += 1;
          fail(new Error("during close"));
        },
        on: (_event, listener) => (fail = listener),
      }),
    );
    closeWatchers([live]);
    assert.equal(live.size, 0);
    const successor = authorWatchHandles().open("place");
    assert.ok(install(successor));
    fail(new Error("after close"));
    assert.deepEqual(reports, [], "retired owner reported a watch loss");
    assert.equal(live.get("place"), successor);
    assert.equal(closed, 1);
  });
  ledger.row("refusals among several members", () => {
    const { closed, open, refusals } = authorWatchHandles();
    const refusal = new Error("handle");
    const cleanup = new Error("cleanup");
    refusals.set("a", refusal);
    const first = new Map(["a", "b"].map((name) => [name, open(name)]));
    const second = new Map([["c", open("c")]]);
    assert.throws(
      () =>
        closeWatchers(
          [first, second],
          [
            () => {
              throw cleanup;
            },
            () => closed.push("rest"),
          ],
        ),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [refusal, cleanup]);
        return true;
      },
    );
    assert.deepEqual(closed, ["a", "b", "c", "rest"]);
    assert.equal(first.size + second.size, 0);
  });
  ledger.throwIfFailed("the end of a watch owner left a handle");
}
