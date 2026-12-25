import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import { endWatchWithDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/endWatchWithDirectory";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a native close failure leaves no sibling behind (#3141).
 *
 * 1. Retire three Linux handles together and refuse two closes.
 * 2. Fail a Windows parent that refuses to close and check both children.
 * 3. Fail a live registration and then retire two obsolete registrations.
 * 4. Refuse a subscription and its cleanup. Require both failures.
 *
 * @evidence contracts/testing.md#behavioral-verification The adapters receive close and error callbacks through their normal registration paths.
 * @evidence contracts/testing.md#independent-expectations Named handles record the order of attempts. Each thrown object and reported backend error must reach the caller.
 * @evidence contracts/testing.md#distinguishing-cases Deferred release, a failing shared parent, an active error and obsolete handles have different owners. A repeat must do nothing.
 * @evidence contracts/testing.md#execution-ownership The unit owns all directories, handles and deferred callbacks. No operating system watch or timer runs.
 */
export function test_watch_retirement_survives_native_close_failures(): void {
  const closed: string[] = [];
  const failures = new Map<string, Error>();
  const listeners = new Map<string, (error: Error) => void>();
  const reports: unknown[] = [];
  const backend = new Error("backend");
  const refusal = new Error("close");
  const other = new Error("another close");
  const open = (name: string): DirectoryWatcher => ({
    close: () => {
      closed.push(name);
      if (failures.has(name)) throw failures.get(name);
    },
    on: (_, report) => listeners.set(name, report),
  });
  const native = open as unknown as FilesystemWatch;
  const pending: (() => void)[] = [];
  const gauge = new InotifyQueueGauge(native, 8, (task) => pending.push(task));
  const options = { persistent: true } as const;
  failures.set("a", refusal).set("c", other);
  for (const name of ["a", "b", "c"])
    gauge.watch(name, options, () => undefined).close();
  assert.equal(pending.length, 1);
  assert.throws(pending.shift()!, (error: unknown) => {
    assert.deepEqual(closed.splice(0), ["a", "b", "c"], "lost retired handle");
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0], refusal);
    assert.equal(error.errors[1], other);
    return true;
  });
  gauge.watch("d", options, () => undefined).close();
  pending.shift()!();
  assert.deepEqual(closed.splice(0), ["d"]);

  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-parent-"));
  const children = ["one", "two"].map((name) => path.join(root, name));
  const watch = endWatchWithDirectory(native);
  failures.set(root, refusal);
  const handles = children.map((name) => {
    fs.mkdirSync(name);
    const handle = watch(name, options, () => undefined);
    handle.on("error", (error) => reports.push(error));
    return handle;
  });
  assert.throws(
    () => listeners.get(root)!(backend),
    (error: unknown) => error === refusal,
  );
  assert.deepEqual(reports.splice(0), [backend, backend]);
  for (const handle of handles) handle.close();
  assert.deepEqual(closed.splice(0), [root, ...children]);

  const live = new Map<string, DirectoryWatcher>();
  const sync = (...names: string[]) =>
    syncWatchers(
      live,
      new Map(names.map((name) => [name, name])),
      open,
      (_, error) => reports.push(error),
    );
  assert.ok(sync("a", "c", "d"));
  assert.throws(
    () => listeners.get("a")!(backend),
    (error: unknown) => error === refusal,
  );
  assert.equal(reports.shift(), backend);
  assert.throws(
    () => sync(),
    (error: unknown) => error === other,
  );
  assert.ok(sync());
  assert.deepEqual(closed, ["a", "c", "d"]);
  assert.equal(live.size, 0);

  const broken = (name: string): DirectoryWatcher => ({
    ...open(name),
    on: () => {
      throw backend;
    },
  });
  const subscribed = syncWatchers(
    live,
    new Map([["a", "a"]]),
    broken,
    (_, error) => reports.push(error),
  );
  assert.equal(subscribed, false);
  const failure = reports.shift();
  assert.ok(failure instanceof AggregateError);
  assert.equal(failure.errors[0], backend);
  assert.equal(failure.errors[1], refusal);
  assert.deepEqual(closed.splice(0), ["a", "c", "d", "a"]);
  assert.equal(live.size, 0);

  failures.clear();
  const at = (name: string) => (name === root ? open(name) : broken(name));
  const failing = endWatchWithDirectory(at as unknown as FilesystemWatch);
  assert.throws(
    () => failing(children[0]!, options, () => undefined),
    (error: unknown) => error === backend,
  );
  assert.deepEqual(closed, [root, children[0]]);
}
