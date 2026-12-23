import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { projectInputAvailableWatchDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputAvailableWatchDirectory";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies watcher reconciliation keeps coverage and nothing else.
 *
 * A newly promoted descendant can reject `fs.watch` while its recursive
 * ancestor is still the only live coverage. The old handle must remain until a
 * replacement exists, and the retry must fall back to that working ancestor. A
 * watcher that covers nothing desired must go whatever failed: kept, it can
 * hold the very watches the desired set lacks.
 *
 * 1. Reject descendant creation and assert the ancestor stays open while the
 *    watcher of another directory closes.
 * 2. Retry successfully and assert creation precedes ancestor closure.
 * 3. Replace two watchers by two others in a system that grants two, and assert
 *    both open without a report.
 * 4. Desire three in a system that grants one and assert one report that names
 *    the system's limit under the refusal's own code, and no further attempt.
 * 5. Reject the descendant root and assert retry selection falls back upward.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls syncWatchers with a fake watcher map and a creator that throws or succeeds, and compares the order of creations and closures, the live keys, the reports and the result; then calls projectInputAvailableWatchDirectory with a rejected descendant and asserts it returns the existing parent.
 * @evidence contracts/testing.md#independent-expectations The expected event order, map keys and boolean results are authored literals: a desired set that fits the granted number opens whole, whatever was open before. The fallback directory is the parent created in the test and resolved with fs.realpathSync.native rather than computed by the function.
 * @evidence contracts/testing.md#distinguishing-cases One rejected creation keeps the watcher that covers its place and closes the one that does not. A limit that obsolete watchers use up is contrasted with one the desired set exceeds by itself, under each platform's code and limit. A root with no existing parent or a project-root ceiling is not covered.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; it calls syncWatchers with fake watcher objects and projectInputAvailableWatchDirectory over real temporary directories, not WatchTopology itself. No compiler child or native watcher opens; native path identity may perform a read-only Windows case query.
 */
export function test_watch_topology_reconciles_project_input_watchers_transactionally() {
  const events: string[] = [];
  const errors: unknown[] = [];
  const watcher = (name: string): FakeWatcher =>
    new FakeWatcher(() => events.push(`close ${name}`));
  const watchers = new Map<string, FakeWatcher>(
    ["ancestor", "stranger"].map((name) => [name, watcher(name)]),
  );
  const desired = new Map([["descendant", "descendant"]]);
  const synchronize = (create: (location: string) => FakeWatcher): boolean =>
    syncWatchers(
      watchers,
      desired,
      (location) => {
        events.push(`create ${location}`);
        return create(location);
      },
      (_location, error) => errors.push(error),
      undefined,
      (key, place) => key === "ancestor" && place === "descendant",
    );

  assert.equal(
    synchronize(() => {
      throw new Error("watch rejected");
    }),
    false,
  );
  assert.deepEqual([...watchers.keys()], ["ancestor"]);
  assert.deepEqual(events, ["create descendant", "close stranger"]);
  assert.equal(errors.length, 1);

  events.length = 0;
  assert.equal(synchronize(watcher), true);
  assert.deepEqual(events, ["create descendant", "close ancestor"]);
  assert.deepEqual([...watchers.keys()], ["descendant"]);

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
      errors.length = 0;
      const complete = syncWatchers(
        held,
        new Map(after.map((name) => [name, name])),
        open,
        (_location, error) => errors.push(error),
        undefined,
        undefined,
        platform,
      );
      return { attempts, complete, held: [...held.keys()], live };
    };

    // The watches nobody desires any more are what the desired ones lack.
    assert.deepEqual(move(2, ["a", "b"], ["c", "d"]), {
      attempts: ["c", "c", "d"],
      complete: true,
      held: ["c", "d"],
      live: 2,
    });
    assert.equal(errors.length, 0);

    // An exhausted system refuses every later path alike, so the pass ends.
    assert.deepEqual(move(1, ["a"], ["c", "d", "e"]), {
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
  }

  const root = TestProject.tmpdir("ttsc-project-input-watch-rollback-");
  const ancestor = path.join(root, "ancestor");
  const descendant = path.join(ancestor, "descendant");
  fs.mkdirSync(descendant, { recursive: true });
  const identities = createProjectInputPathIdentityContext();
  const rejected = new Set([identities.resolve(descendant).key]);
  assert.equal(
    projectInputAvailableWatchDirectory(descendant, rejected, identities),
    realpath(ancestor),
  );
}

class FakeWatcher {
  public constructor(private readonly onClose: () => void) {}

  public close(): void {
    this.onClose();
  }

  public on(_event: "error", _listener: (error: Error) => void): FakeWatcher {
    return this;
  }
}

function realpath(location: string): string {
  return fs.realpathSync.native?.(location) ?? fs.realpathSync(location);
}
