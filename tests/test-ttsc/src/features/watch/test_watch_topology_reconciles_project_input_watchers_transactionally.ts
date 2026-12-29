import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies watcher reconciliation keeps coverage and nothing else.
 *
 * A newly promoted descendant can reject `fs.watch` while its recursive
 * ancestor is still the only live coverage. The old handle must remain until a
 * replacement exists. A watcher that covers nothing desired must go whatever
 * failed: kept, it can hold the very watches the desired set lacks.
 *
 * 1. Reject descendant creation: the ancestor stays open while the watcher of
 *    another directory closes. The retry succeeds, and creation precedes the
 *    closure of the ancestor.
 * 2. Retire, replace and end a watcher: only the live registration can report a
 *    failure (samchon/ttsc#3130).
 * 3. Replace two watchers by two others in a system that grants two: both open
 *    without a report.
 * 4. Desire three in a system that grants one: one report names the system's limit
 *    under the refusal's own code, and no further attempt follows.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls syncWatchers with authored watchers and a creator that throws or succeeds, and compares the order of creations and closures, the live keys, the reports and the result.
 * @evidence contracts/testing.md#independent-expectations The expected event order, map keys and boolean results are authored literals: a desired set that fits the granted number opens whole, whatever was open before.
 * @evidence contracts/testing.md#distinguishing-cases One rejected creation keeps the watcher that covers its place and closes the one that does not. A limit that obsolete watchers use up is contrasted with one the desired set exceeds by itself, under each platform's code and limit.
 * @evidence contracts/testing.md#execution-ownership Each row owns its set and its authored watchers. No native watch opens.
 */
export function test_watch_topology_reconciles_project_input_watchers_transactionally(): void {
  const ledger = new TestFailureLedger();
  ledger.row("a promoted descendant", () => {
    const events: string[] = [];
    const errors: unknown[] = [];
    const watcher = (name: string): FakeWatcher =>
      new FakeWatcher(() => events.push(`close ${name}`));
    const watchers = new Map<string, FakeWatcher>(
      ["ancestor", "stranger"].map((name) => [name, watcher(name)]),
    );
    const synchronize = (create: (location: string) => FakeWatcher): boolean =>
      syncWatchers(
        watchers,
        new Map([["descendant", "descendant"]]),
        (location) => {
          events.push(`create ${location}`);
          return create(location);
        },
        (_location, error) => errors.push(error),
        undefined,
        (key, place) => key === "ancestor" && place === "descendant",
      );
    const rejection = new Error("watch rejected");
    assert.equal(
      synchronize(() => {
        throw rejection;
      }),
      false,
    );
    assert.deepEqual([...watchers.keys()], ["ancestor"]);
    assert.deepEqual(events, ["create descendant", "close stranger"]);
    assert.deepEqual(errors, [rejection]);

    events.length = 0;
    assert.equal(synchronize(watcher), true);
    assert.deepEqual(events, ["create descendant", "close ancestor"]);
    assert.deepEqual([...watchers.keys()], ["descendant"]);
  });

  ledger.row("a replaced watcher", () => {
    const live = new Map<string, FakeWatcher>();
    const reports: unknown[] = [];
    let closed = 0;
    const install = (next: FakeWatcher) =>
      syncWatchers(
        live,
        new Map([["place", "place"]]),
        () => next,
        (_location, error) => reports.push(error),
      );
    const prior = new FakeWatcher(() => {
      if (++closed === 1) prior.emit("error", new Error("during close"));
    });
    assert.equal(install(prior), true);
    const unexpected = () => assert.fail("retirement opened a watch");
    syncWatchers(live, new Map(), unexpected, unexpected);
    const current = new FakeWatcher(() => ++closed);
    assert.equal(install(current), true);
    prior.emit("error", new Error("after close"));
    assert.deepEqual(reports, [], "retired owner reported a watch loss");
    assert.equal(live.get("place"), current);
    assert.equal(closed, 1);
    const loss = new Error("current");
    current.emit("error", loss);
    current.emit("error", new Error("duplicate"));
    assert.equal(live.size, 0);
    assert.deepEqual(reports, [loss]);
    assert.equal(closed, 2);
  });

  for (const [code, platform, limit] of [
    ["ENOSPC", "linux", "fs.inotify.max_user_watches"],
    ["EMFILE", "linux", "fs.inotify.max_user_instances"],
    ["EMFILE", "darwin", "the limit of open files"],
    ["EMFILE", "win32", "the limit of open files"],
  ] as const) {
    /** Go from `before` to `after` in a system that grants `granted` watches. */
    const move = (granted: number, before: string[], after: string[]) => {
      let live = 0;
      const attempts: string[] = [];
      const errors: unknown[] = [];
      const open = (location: string): FakeWatcher => {
        attempts.push(location);
        if (live === granted)
          throw Object.assign(new Error(`${code}: no watch left`), { code });
        live += 1;
        return new FakeWatcher(() => (live -= 1));
      };
      const held = new Map<string, FakeWatcher>(
        before.map((name) => [name, open(name)]),
      );
      attempts.length = 0;
      const complete = syncWatchers(
        held,
        new Map(after.map((name) => [name, name])),
        open,
        (_location, error) => errors.push(error),
        undefined,
        undefined,
        platform,
      );
      return {
        errors,
        result: { attempts, complete, held: [...held.keys()], live },
      };
    };

    ledger.row(`${platform} ${code}: obsolete watches hold the limit`, () => {
      const { errors, result } = move(2, ["a", "b"], ["c", "d"]);
      assert.deepEqual(result, {
        attempts: ["c", "c", "d"],
        complete: true,
        held: ["c", "d"],
        live: 2,
      });
      assert.deepEqual(errors, []);
    });
    ledger.row(`${platform} ${code}: the desired set exceeds the limit`, () => {
      const { errors, result } = move(1, ["a"], ["c", "d", "e"]);
      assert.deepEqual(result, {
        attempts: ["c", "c", "d"],
        complete: false,
        held: ["c"],
        live: 1,
      });
      assert.equal(errors.length, 1);
      const report = errors[0] as NodeJS.ErrnoException;
      assert.equal(report.code, code);
      assert.ok(report.message.startsWith(`${code}: no watch left. `));
      assert.ok(report.message.includes(limit), report.message);
    });
  }
  ledger.throwIfFailed("a reconciliation lost or kept the wrong watch");
}

class FakeWatcher extends EventEmitter {
  public constructor(private readonly onClose: () => void) {
    super();
  }

  public close(): void {
    this.onClose();
  }
}
