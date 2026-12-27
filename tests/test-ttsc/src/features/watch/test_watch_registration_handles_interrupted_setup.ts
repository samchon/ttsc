import assert from "node:assert/strict";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";

/**
 * Verifies that a watch becomes live only after setup succeeds (#3202).
 *
 * 1. Refuse a subscription synchronously and keep its covering parent.
 * 2. Replace the parent and deliver another error from the failed handle.
 * 3. Stop the owner during creation, subscription and limit recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification The real reconciliation loop receives errors and shutdown through injected handles.
 * @evidence contracts/testing.md#independent-expectations Named keys, ordered close attempts and the original error identify the required owners and reports.
 * @evidence contracts/testing.md#distinguishing-cases A rejected child needs its parent. A successful replacement retires that parent. Shutdown permits neither publication nor retry.
 * @evidence contracts/testing.md#execution-ownership The unit owns the live map and drives every callback without native watches or timers.
 */
export function test_watch_registration_handles_interrupted_setup(): void {
  const live = new Map<string, DirectoryWatcher>();
  const desired = new Map([["child", "child"]]);
  const closed: string[] = [];
  const reports: unknown[] = [];
  const refused = new Error("refused");
  const late = new Error("late");
  let active = true;
  const sync = (open: () => DirectoryWatcher) =>
    syncWatchers(
      live,
      desired,
      open,
      (_, error) => reports.push(error),
      () => active,
      (key, place) => key === "parent" && place === "child",
    );
  const healthy = (name: string): DirectoryWatcher => ({
    on: () => undefined,
    close: () => closed.push(name),
  });
  live.set("parent", healthy("parent"));
  let notify!: (error: Error) => void;
  const accepted = sync(() => ({
    on: (_, listener) => {
      notify = listener;
      listener(refused);
    },
    close: () => {
      closed.push("refused");
      notify(late);
    },
  }));
  assert.equal(accepted, false, "published a failed subscription");
  assert.deepEqual([...live.keys()], ["parent"]);
  const child = healthy("child");
  assert.ok(sync(() => child));
  notify(late);
  assert.equal(live.get("child"), child);
  assert.deepEqual(closed, ["refused", "parent"]);
  assert.equal(reports.length, 1);
  assert.equal(reports.pop(), refused);
  live.delete("child");
  child.close();

  for (const phase of ["create", "subscribe"]) {
    active = true;
    const complete = sync(() => {
      if (phase === "create") active = false;
      return {
        ...healthy(phase),
        on: () => {
          assert.equal(phase, "subscribe");
          active = false;
        },
      };
    });
    assert.equal(complete, false);
    assert.equal(live.size, 0);
  }
  assert.deepEqual(closed.slice(2), ["child", "create", "subscribe"]);
  active = true;
  live.set("parent", {
    on: () => undefined,
    close: () => {
      active = false;
    },
  });
  let attempts = 0;
  const retried = sync(() => {
    attempts++;
    throw Object.assign(new Error("limit"), { code: "ENOSPC" });
  });
  assert.equal(retried, false);
  assert.equal(attempts, 1);
  assert.equal(live.size, 0);
  assert.equal(reports.length, 0);
}
