import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { projectInputAvailableWatchDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputAvailableWatchDirectory";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies project-input watcher reconciliation is transactional.
 *
 * A newly promoted descendant can reject `fs.watch` while its recursive
 * ancestor is still the only live coverage. The old handle must remain until a
 * replacement exists, and the retry must fall back to that working ancestor.
 *
 * 1. Reject descendant creation and assert the ancestor stays open.
 * 2. Retry successfully and assert creation precedes ancestor closure.
 * 3. Refuse the second of three creations for lack of watches and assert one
 *    report that names the system's limit under the refusal's own code, no
 *    third attempt and no lost watcher.
 * 4. Reject the descendant root and assert retry selection falls back upward.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls syncWatchers with a fake watcher map and a creator that first throws then succeeds, asserting the ancestor stays open and in the map after the failure, "create descendant" precedes "close ancestor" after success, and the result flags; then calls projectInputAvailableWatchDirectory with a rejected descendant and asserts it returns the existing parent.
 * @evidence contracts/testing.md#independent-expectations The expected event order, map keys and boolean results are authored literals from the transactional contract (create before close, keep on failure), and the fallback directory is the parent created in the test and resolved with fs.realpathSync.native rather than computed by the function.
 * @evidence contracts/testing.md#distinguishing-cases A failed creation (returns false, ancestor kept, one error) is contrasted with a successful one (returns true, create then close, only the descendant left), and a rejected descendant directory falls back to its ancestor. A root with no existing parent or a project-root ceiling is not covered.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/watch; it calls syncWatchers with fake watcher objects and projectInputAvailableWatchDirectory over real temporary directories, not WatchTopology itself. No compiler child or native watcher opens; native path identity may perform a read-only Windows case query.
 */
export function test_watch_topology_reconciles_project_input_watchers_transactionally() {
  const events: string[] = [];
  const errors: unknown[] = [];
  const watchers = new Map<string, FakeWatcher>([
    [
      "ancestor",
      new FakeWatcher(() => {
        events.push("close ancestor");
      }),
    ],
  ]);
  const desired = new Map([["descendant", "descendant"]]);

  assert.equal(
    syncWatchers(
      watchers,
      desired,
      () => {
        events.push("create descendant");
        throw new Error("watch rejected");
      },
      (_location, error) => errors.push(error),
    ),
    false,
  );
  assert.deepEqual([...watchers.keys()], ["ancestor"]);
  assert.deepEqual(events, ["create descendant"]);
  assert.equal(errors.length, 1);

  events.length = 0;
  assert.equal(
    syncWatchers(
      watchers,
      desired,
      () => {
        events.push("create descendant");
        return new FakeWatcher(() => {
          events.push("close descendant");
        });
      },
      (_location, error) => errors.push(error),
    ),
    true,
  );
  assert.deepEqual(events, ["create descendant", "close ancestor"]);
  assert.deepEqual([...watchers.keys()], ["descendant"]);

  // An exhausted system refuses every later path alike, so the pass ends.
  for (const [code, platform, limit] of [
    ["ENOSPC", "linux", "fs.inotify.max_user_watches"],
    ["EMFILE", "linux", "fs.inotify.max_user_instances"],
    ["EMFILE", "darwin", "the limit of open files"],
    ["EMFILE", "win32", "the limit of open files"],
  ] as const) {
    const attempts: string[] = [];
    errors.length = 0;
    assert.equal(
      syncWatchers(
        watchers,
        new Map(["first", "second", "third"].map((name) => [name, name])),
        (location) => {
          attempts.push(location);
          if (location === "first") return new FakeWatcher(() => undefined);
          throw Object.assign(new Error(`${code}: no watch left`), { code });
        },
        (_location, error) => errors.push(error),
        undefined,
        platform,
      ),
      false,
    );
    assert.deepEqual(attempts, ["first", "second"]);
    assert.deepEqual([...watchers.keys()], ["descendant", "first"]);
    assert.equal(errors.length, 1);
    const report = errors[0] as NodeJS.ErrnoException;
    assert.equal(report.code, code);
    assert.ok(report.message.startsWith(`${code}: no watch left. `));
    assert.ok(report.message.includes(limit), report.message);
    watchers.delete("first");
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
