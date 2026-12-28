import assert from "node:assert/strict";

import { AuthoredLock } from "../../internal/AuthoredLock";
import {
  built,
  playRuntimeBuilds,
  reused,
} from "../../internal/playRuntimeBuilds";

/**
 * Verifies a runtime build that lost its lock leaves the one of its successor.
 *
 * A waiter in another container cannot see whether the producer lives, so it
 * takes the lock over after two minutes, and both runs build. A producer that
 * then released the lock it began with would free the one of its successor and
 * let a third run build as well. No run may start a thread to keep its lock:
 * one that did took about 14 MiB of every run (samchon/ttsc#2896).
 *
 * 1. Take the lock from a producer that builds, and let a second run build too.
 * 2. End the two builds in either order. Each must serve its own bytes, and only
 *    the second may free the lock that the second holds.
 * 3. Start a later run, which must reuse the whole record of the last one.
 *
 * @evidence contracts/testing.md#behavioral-verification Threads that load the store separately drive RuntimeBuildCache.run against one directory; each reports whether its build ran, whose bytes it served and how many threads Node saw it start, and the lock itself names the generation that holds it.
 * @evidence contracts/testing.md#independent-expectations Gates decide which run ends last, so whose bytes each run serves and which end frees the lock follow from the order that the unit authors.
 * @evidence contracts/testing.md#distinguishing-cases The producer that lost its lock ends before and after its successor. A release that asked for no generation would free the lock while the successor still builds, and a record of mixed runs would not equal the bytes of the last one.
 * @evidence contracts/testing.md#execution-ownership Three threads serve both orders in turn and start no process; every gate is opened before they are ended.
 */
export async function test_a_runtime_build_that_lost_its_lock_leaves_the_one_of_its_successor(): Promise<void> {
  await playRuntimeBuilds(
    "a runtime build freed what its successor holds",
    async (scenario) => {
      for (const [first, last] of [
        ["a", "b"],
        ["b", "a"],
      ] as const)
        await scenario(`${last} ends last`, async (c) => {
          const holder = () => AuthoredLock.holder(c.lock());
          const a = c.start("a", "defer");
          await c.wait(() => c.has("a-building"), "a");
          assert.equal(c.lock().reclaim(holder()!), "retired");
          const b = c.start("b", "defer");
          await c.wait(() => c.has("b-building"), "b to build as well");
          const successor = holder();
          assert.ok(successor);
          const runs = { a, b };
          c.open(`${first}-finish`, `${first}-publish`);
          assert.deepEqual(await runs[first], built(first));
          assert.equal(
            holder(),
            first === "a" ? successor : undefined,
            "only b frees the lock b holds",
          );
          c.open(`${last}-finish`, `${last}-publish`);
          assert.deepEqual(await runs[last], built(last));
          assert.equal(holder(), undefined);
          c.open("c-finish", "c-publish");
          assert.deepEqual(await c.start("c", "defer"), reused(last));
        });
    },
  );
}
