import assert from "node:assert/strict";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorWatchHandles } from "../../internal/authorWatchHandles";

/**
 * Verifies a reconciled set of watches keeps no watch that failed, whatever the
 * close of a handle throws (samchon/ttsc#3141).
 *
 * 1. Fail a live watch whose close refuses: its failure is reported and its key
 *    leaves the set.
 * 2. Drop two watches of which one refuses to close: the other closes too, and the
 *    next pass has nothing left to close.
 * 3. Refuse a subscription and the close after it: the report holds both errors,
 *    the subscription first.
 * 4. Fail a live watch while another one opens and is refused: the first is told
 *    as ended and the second as never opened (samchon/ttsc#3397).
 *
 * @evidence contracts/testing.md#behavioral-verification The real reconciliation opens, fails and closes handles that the unit supplied.
 * @evidence contracts/testing.md#independent-expectations The names of the handles give the order of the closes, and every thrown or reported error is an authored object.
 * @evidence contracts/testing.md#distinguishing-cases A live, an obsolete and an unpublished handle refuse to close in turn. A healthy handle stands behind the one that refuses.
 * @evidence contracts/testing.md#execution-ownership Each row owns its set and its handles. No native watch opens.
 */
export function test_watch_retirement_survives_native_close_failures(): void {
  const ledger = new TestFailureLedger();
  const backend = new Error("backend");
  const refusal = new Error("close");
  const wanted = (names: readonly string[]) =>
    new Map(names.map((name) => [name, name]));
  /** A set with these watches open, and what it reported since. */
  const start = (...names: string[]) => {
    const handles = authorWatchHandles();
    const live = new Map<string, DirectoryWatcher>();
    const reports: unknown[] = [];
    const sync = (...next: string[]) =>
      syncWatchers(live, wanted(next), handles.open, (_location, error) =>
        reports.push(error),
      );
    assert.ok(sync(...names));
    return { ...handles, live, reports, sync };
  };

  ledger.row("a live watch fails and refuses to close", () => {
    const { closed, fail, live, refusals, reports } = start("a", "b");
    refusals.set("a", refusal);
    assert.throws(
      () => fail("a", backend),
      (error: unknown) => error === refusal,
    );
    assert.deepEqual(reports, [backend]);
    assert.deepEqual(closed, ["a"]);
    assert.deepEqual([...live.keys()], ["b"]);
  });
  ledger.row("an obsolete watch refuses to close", () => {
    const { closed, live, refusals, reports, sync } = start("a", "b");
    refusals.set("a", refusal);
    assert.throws(
      () => sync(),
      (error: unknown) => error === refusal,
    );
    assert.deepEqual(closed, ["a", "b"]);
    assert.equal(live.size, 0);
    assert.ok(sync());
    assert.deepEqual(closed, ["a", "b"], "closed a retired handle again");
    assert.deepEqual(reports, []);
  });
  ledger.row("a refused subscription refuses to close", () => {
    const { closed, live, open, refusals, reports } = start();
    refusals.set("a", refusal);
    const complete = syncWatchers(
      live,
      wanted(["a"]),
      (location): DirectoryWatcher => ({
        ...open(location),
        on: () => {
          throw backend;
        },
      }),
      (_location, error) => reports.push(error),
    );
    assert.equal(complete, false);
    assert.equal(live.size, 0);
    assert.deepEqual(closed, ["a"]);
    assert.equal(reports.length, 1);
    const report = reports[0];
    assert.ok(report instanceof AggregateError);
    assert.deepEqual(report.errors, [backend, refusal]);
  });
  ledger.row("a live watch fails while another one opens", () => {
    const live = new Map<string, DirectoryWatcher>();
    const phases: string[] = [];
    const registrations: (() => boolean)[] = [];
    let end!: (error: Error) => void;
    const complete = syncWatchers(
      live,
      wanted(["live", "refused"]),
      (location, _key, current): DirectoryWatcher => {
        assert.ok(current());
        registrations.push(current);
        return {
          on: (_event, report) => {
            if (location === "live") {
              end = report;
              return;
            }
            end(backend);
            report(refusal);
          },
          close: () => assert.equal(current(), false),
        };
      },
      (location, _error, _missing, ended) =>
        phases.push(ended ? `ended ${location}` : `setup ${location}`),
    );
    assert.equal(complete, false);
    assert.deepEqual(phases, ["ended live", "setup refused"]);
    assert.deepEqual(
      registrations.map((current) => current()),
      [false, false],
    );
    assert.equal(live.size, 0);
  });
  ledger.throwIfFailed("a failed watch stayed in the set");
}
