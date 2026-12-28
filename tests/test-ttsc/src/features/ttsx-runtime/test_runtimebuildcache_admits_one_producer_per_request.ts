import assert from "node:assert/strict";

import {
  built,
  playRuntimeBuilds,
  reused,
} from "../../internal/playRuntimeBuilds";

/**
 * Verifies concurrent runs of one runtime build request compile it once.
 *
 * Each run calls the production store on its own thread, with its build and its
 * publication held open by gate files. A run that misses while another produces
 * the request must wait for that build to be stored or parked, then reuse it
 * instead of compiling. Leave the build gate of a reader open so that an
 * unexpected build reports its own bytes instead of waiting for the test.
 *
 * 1. A deferring producer holds its build and then its publication open while a
 *    second run misses; the second run must reuse the stored record.
 * 2. A producer whose launcher parks its builds publishes at once when a run is
 *    waiting, and only then; alone it leaves a park request and no record.
 * 3. A run that adopted a parked build holds the request until it stored it again;
 *    a run that misses meanwhile reuses that record.
 * 4. Two runs wait for a producer whose build fails, as a project with a type
 *    error does; both must then build at once rather than one waiting for the
 *    other, so N concurrent runs cost two builds of time, not N. A park-in
 *    producer whose build is over the store's byte limit while a run waits must
 *    still leave its build to the launcher, and the waiter builds.
 *
 * No run of any scenario may start a thread: one that renewed the lock during a
 * compile took about 14 MiB of every run (samchon/ttsc#2896).
 *
 * @evidence contracts/testing.md#behavioral-verification Threads that load the store separately drive RuntimeBuildCache.run against one directory; each reports whether its build ran, which run's bytes it served and how many threads Node saw it start, and the store's files show whether a record or a park request was written.
 * @evidence contracts/testing.md#independent-expectations Gates decide which run builds first and when it publishes, so "one build, the waiter serves the producer's bytes" follows from the scenario, not from the admission code.
 * @evidence contracts/testing.md#distinguishing-cases A deferred publication, a park-in producer with and without a waiter, an oversized one with a waiter, an adoption of a parked build and a failed producer each take a different admission path; a waiter that built would report its own bytes, and a waiter that waited behind another would never reach its build while both are held open.
 * @evidence contracts/testing.md#execution-ownership Three threads serve every scenario in turn and start no process; every gate is opened before they are ended.
 */
export async function test_runtimebuildcache_admits_one_producer_per_request(): Promise<void> {
  await playRuntimeBuilds(
    "runtime build admission failed",
    async (scenario) => {
      await scenario(
        "a deferred producer serves a run that missed",
        async (c) => {
          const a = c.start("a", "defer");
          await c.wait(() => c.has("a-building"), "a");
          const b = c.start("b", "defer");
          await c.wait(c.waiting, "b to wait");
          c.open("a-finish");
          // The build is done but not stored yet: a release would have removed
          // the generation that records b as its waiter.
          await c.wait(() => c.has("a-returned"), "a's build to return");
          assert.equal(
            c.waiting(),
            true,
            "b keeps waiting for the publication",
          );
          assert.equal(c.has("b-returned"), false);
          c.open("a-publish", "b-finish", "b-publish");
          assert.deepEqual(await a, built("a"));
          assert.deepEqual(await b, reused("a"));
          assert.equal(c.has("b-building"), false);
        },
      );

      await scenario("a park-in producer publishes for a waiter", async (c) => {
        const a = c.start("a", "parkIn");
        await c.wait(() => c.has("a-building"), "a");
        const b = c.start("b", "parkIn");
        await c.wait(c.waiting, "b to wait");
        c.open("a-finish", "b-finish");
        assert.deepEqual(await a, built("a"));
        assert.deepEqual(await b, reused("a"));
        assert.equal(c.records(), 1, "published at once");
      });

      await scenario(
        "a park-in producer alone leaves its build to the launcher",
        async (c) => {
          c.open("a-finish");
          assert.deepEqual(await c.start("a", "parkIn"), built("a"));
          assert.equal(c.records(), 0, "nobody waited, so nothing published");
          assert.notEqual(
            c.requests("a"),
            0,
            "a park request for the launcher",
          );
        },
      );

      await scenario(
        "an adopter holds the request until it is stored",
        async (c) => {
          c.open("seed-finish");
          assert.deepEqual(await c.start("seed", "park"), built("seed"));
          c.open("a-finish", "b-finish");
          const a = c.start("a", "defer");
          // The adopter takes the request when it adopts the parked build.
          await c.wait(c.held, "a to adopt");
          const b = c.start("b", "defer");
          await c.wait(c.waiting, "b to wait");
          c.open("a-publish", "b-publish");
          assert.deepEqual(await a, reused("seed"));
          assert.deepEqual(await b, reused("seed"));
          assert.equal(c.has("a-building"), false);
        },
      );

      await scenario(
        "runs that waited for a failed build build together",
        async (c) => {
          const a = c.start("a", "defer", { fail: true });
          await c.wait(() => c.has("a-building"), "a");
          const waiters = [c.start("b", "defer"), c.start("c", "defer")];
          await c.wait(() => c.waiting(2), "b and c to wait");
          c.open("a-finish", "a-publish");
          // Neither build may finish yet, so one of them waiting for the other
          // would never start building.
          await c.wait(
            () => c.has("b-building") && c.has("c-building"),
            "b and c to build at once",
          );
          c.open("b-finish", "b-publish", "c-finish", "c-publish");
          assert.deepEqual(await a, { ...built("a"), text: "", status: 1 });
          assert.deepEqual(await Promise.all(waiters), [
            built("b"),
            built("c"),
          ]);
        },
      );

      await scenario(
        "an oversized park-in producer leaves its build to the launcher for a waiter",
        async (c) => {
          const a = c.start("a", "parkIn", { maxBytes: 4 });
          await c.wait(() => c.has("a-building"), "a");
          const b = c.start("b", "parkIn", { maxBytes: 4 });
          await c.wait(c.waiting, "b to wait");
          c.open("a-finish", "b-finish");
          assert.deepEqual(await a, built("a"));
          assert.deepEqual(await b, built("b"));
          assert.equal(c.records(), 0, "neither build fits the store");
          assert.notEqual(
            c.requests("a"),
            0,
            "a park request for the launcher",
          );
        },
      );
    },
  );
}
