import assert from "node:assert/strict";

import { InotifyQueueGauge } from "../../../../../packages/ttsc/src/launcher/internal/watch/InotifyQueueGauge";
import { authorWatchHandles } from "../../internal/authorWatchHandles";

/**
 * Verifies a Linux queue releases every closed watch although some refuse
 * (samchon/ttsc#3141).
 *
 * The handles of closed watches are released together after the next read. One
 * that refuses must not leave the ones behind it open.
 *
 * 1. Close three watches, of which the first and the last refuse: one release
 *    waits, and it attempts all three and throws both refusals in their order.
 * 2. Close another watch: its release closes that one alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real gauge retires handles that the unit supplied, and the unit ends its read.
 * @evidence contracts/testing.md#independent-expectations The names of the closed watches and the two thrown errors are authored.
 * @evidence contracts/testing.md#distinguishing-cases The healthy handle stands between two that refuse, so a release that stops at the first fails. The later release tells whether the refused ones were kept.
 * @evidence contracts/testing.md#execution-ownership The unit owns every handle and the end of each read. No native watch opens.
 */
export function test_a_linux_queue_releases_every_closed_watch_when_two_refuse(): void {
  const { closed, native, refusals } = authorWatchHandles();
  const first = new Error("first refusal");
  const last = new Error("last refusal");
  refusals.set("a", first).set("c", last);
  const reads: (() => void)[] = [];
  const gauge = new InotifyQueueGauge(native, 8, (task) => reads.push(task));
  const retire = (name: string) =>
    gauge.watch(name, { persistent: true }, () => undefined).close();

  for (const name of ["a", "b", "c"]) retire(name);
  assert.deepEqual(closed, []);
  assert.equal(reads.length, 1);
  assert.throws(reads.shift()!, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [first, last]);
    return true;
  });
  assert.deepEqual(closed.splice(0), ["a", "b", "c"], "lost retired handle");

  retire("d");
  reads.shift()!();
  assert.deepEqual(closed, ["d"]);
}
