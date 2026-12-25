import assert from "node:assert/strict";

import { WatchIdle } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchIdle";

/**
 * Verifies idle callers share only work still in progress (#3117).
 *
 * 1. Join one operation from 128 barriers. Count subscriptions and leave a
 *    second operation pending for one caller.
 * 2. Reject the second operation and preserve the exact failure.
 * 3. Close during another wait. Release every caller without an answer and
 *    make no new subscription after close.
 *
 * @evidence contracts/testing.md#behavioral-verification Controlled promises drive the real idle coordinator and expose each subscription to outstanding work.
 * @evidence contracts/testing.md#independent-expectations One shared operation needs one observer. A second operation holds only the caller that named it.
 * @evidence contracts/testing.md#distinguishing-cases Empty turns, concurrent and overlapping waits, rejection and a late host failure after close exercise different settlement paths.
 * @evidence contracts/testing.md#execution-ownership No worker, filesystem, timer or global replacement is involved.
 */
export async function test_watch_idle_joins_each_operation_once(): Promise<void> {
  const idle = new WatchIdle();
  await idle.wait([undefined, undefined, undefined]);
  const shared = Promise.withResolvers<void>();
  let subscriptions = 0;
  const observe = (work: Promise<void>) =>
    new Proxy(work, {
      get(target, key) {
        if (key === "then") {
          ++subscriptions;
          return target.then.bind(target);
        }
        return Reflect.get(target, key);
      },
    });
  const task = observe(shared.promise);
  const waits = Array.from({ length: 128 }, () => idle.wait([task]));
  const other = Promise.withResolvers<void>();
  let settled = false;
  const both = idle.wait([task, other.promise]).finally(() => {
    settled = true;
  });
  shared.resolve();
  await Promise.all(waits);
  assert.equal(subscriptions, 1, "each idle caller subscribed separately");
  assert.equal(settled, false);
  const failure = new Error("listing refused");
  other.reject(failure);
  await assert.rejects(both, (error: unknown) => error === failure);
  const late = Promise.withResolvers<void>();
  const pending = observe(late.promise);
  const closing = [idle.wait([pending]), idle.wait([pending])];
  idle.close();
  await Promise.all(closing);
  late.reject(failure);
  await idle.wait([observe(Promise.resolve())]);
  assert.equal(subscriptions, 2);
}
