import assert from "node:assert/strict";
import type fs from "node:fs";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";

/**
 * Verifies that failed cleanup cannot hide a watch limit (#3356).
 *
 * 1. Exhaust a subscription, a replacement and a Linux queue.
 * 2. Fail cleanup. Check attempts, causes, recovery advice and missing keys.
 * 3. Give only cleanup a limit code and allow the next path to open.
 *
 * @evidence contracts/testing.md#behavioral-verification Real reconciliation and inotify retirement receive ordered errors through supplied registrations.
 * @evidence contracts/testing.md#independent-expectations The authored handles record every attempt. The limit must stop the pass and leave only the original desired watcher.
 * @evidence contracts/testing.md#distinguishing-cases Subscription cleanup, obsolete watchers and deferred Linux handles fail at different layers. A local rejection still permits later paths.
 * @evidence contracts/testing.md#execution-ownership One watch unit controls all handles and queued callbacks without starting native watches or timers.
 */
export function test_watch_limits_survive_cleanup_failures(): void {
  const desired = new Map([
    ["held", "held"],
    ["first", "first"],
    ["next", "next"],
  ]);
  const healthy: DirectoryWatcher = {
    on: () => undefined,
    close: () => undefined,
  };
  for (const mode of ["subscription", "obsolete", "queue", "local"]) {
    const live = new Map([["held", healthy]]);
    const attempts: string[] = [];
    const reports: unknown[] = [];
    const missing: string[] = [];
    const code = mode === "subscription" ? "EMFILE" : "ENOSPC";
    const limit = Object.assign(new Error("limit reached"), { code });
    const local = mode === "local";
    const opening = local ? new Error("path refused") : limit;
    const cleanup = local ? limit : new Error("close failed");
    let closes = 0;
    const broken: DirectoryWatcher = {
      on: (_, report) => report(opening),
      close: () => {
        ++closes;
        throw cleanup;
      },
    };
    const pending: (() => void)[] = [];
    const gauge = new InotifyQueueGauge(
      (location: fs.PathLike) => {
        if (location === "old") return broken;
        throw opening;
      },
      8,
      (task) => pending.push(task),
    );
    const watch = (file: string) =>
      gauge.watch(file, { persistent: true }, () => undefined);
    if (mode === "queue") watch("old").close();
    else if (mode === "obsolete") live.set("old", broken);
    else if (!local) live.set("old", healthy);
    const complete = syncWatchers(
      live,
      desired,
      (file) => {
        attempts.push(file);
        if (file === "next") return healthy;
        if (mode === "queue") return watch(file);
        if (mode === "obsolete") throw opening;
        return broken;
      },
      (_, error, lost?: (key: string) => boolean) => {
        reports.push(error);
        if (lost) missing.push(...[...desired.keys(), "old"].filter(lost));
      },
      undefined,
      undefined,
      "linux",
    );
    for (const task of pending) task();
    assert.deepEqual(
      attempts,
      local ? ["first", "next"] : ["first"],
      "continued after a limit and failed cleanup",
    );
    assert.equal(complete, false);
    assert.equal(closes, 1);
    assert.equal(reports.length, 1);
    assert.deepEqual([...live.keys()], local ? ["held", "next"] : ["held"]);
    assert.deepEqual(missing, local ? [] : ["first", "next"]);
    const report = reports[0] as NodeJS.ErrnoException;
    if (!local) {
      assert.equal(report.code, code);
      assert.match(report.message, /limit reached.*fs\.inotify/);
    }
    const failure = local ? report : report.cause;
    assert.ok(failure instanceof AggregateError);
    assert.equal(failure.errors[0], opening);
    assert.equal(failure.errors[1], cleanup);
  }
}
