import assert from "node:assert/strict";
import fs from "node:fs";

import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a store keeps four states of an identity and 32 publications of
 * ended sessions, the last used ones, beside all that a live process uses.
 *
 * The store outlives every process, so without a bound it would keep each
 * project that was ever built. A bound that also counted live results would
 * make the workers of a large workspace compile again.
 *
 * 1. Publish four states, adopt the oldest, and publish a fifth.
 * 2. Publish 33 other identities while this process uses them.
 * 3. End their session, and publish once more.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish and adopt in one store, and the names of its publications are compared.
 * @evidence contracts/testing.md#independent-expectations Four and 32 are the documented limits. The test sets the date of each publication, so it names the last used ones itself.
 * @evidence contracts/testing.md#distinguishing-cases An adopted against an unused state of one age, and the same 33 publications in a live against an ended session.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. An id that the system reports as gone stands for the ended session; the budget of bytes is owned by test_shared_compile_store_charges_only_unpinned_content.
 */
export async function test_shared_compile_store_bounds_itself(): Promise<void> {
  const store = createSharedCompileStore();
  let clock = Date.now() - 1_000_000;
  /** Publish a state that was used after every earlier one. */
  const publish = async (identity: string, state: string): Promise<void> => {
    await store.publish(identity, state);
    clock += 1_000;
    const used = new Date(clock);
    fs.utimesSync(store.manifest(identity, state), used, used);
  };
  const identity = "a".repeat(32);
  const states = ["1", "2", "3", "4", "5"].map((digit) => digit.repeat(32));
  for (const state of states.slice(0, 4)) await publish(identity, state);
  const adopted = await store.adopt(identity, states[0]!);
  if (adopted?.kind === "compile") adopted.release();
  assert.equal(adopted?.kind, "adopt", "the oldest state is adopted");
  await publish(identity, states[4]!);
  assert.deepEqual(
    store.published(),
    [states[0], states[2], states[3], states[4]].map(
      (state) => `${identity}-${state}`,
    ),
    "the state that was used longest ago is gone",
  );

  const others = Array.from({ length: 33 }, (_, index) =>
    index.toString(16).padStart(32, "0"),
  );
  for (const other of others) await publish(other, "f".repeat(32));
  assert.equal(store.published().length, 37, "a live process uses them all");

  const dead = 0x7fffffff;
  assert.throws(
    () => process.kill(dead, 0),
    { code: "ESRCH" },
    "the system reports the process gone",
  );
  for (const marker of store.uses())
    if (!marker.startsWith(`${identity}-`))
      fs.renameSync(
        store.use(marker),
        store.use(marker.replace(/\.[^.]+$/, `.${dead}`)),
      );
  await publish(identity, states[4]!);
  assert.deepEqual(
    store.published(),
    [
      // The live state of the identity, and the 32 last used of the others: the
      // adopted state, which this process left when it marked a newer one, and
      // 31 of the ended session.
      `${identity}-${states[4]}`,
      `${identity}-${states[0]}`,
      ...others.slice(2).map((other) => `${other}-${"f".repeat(32)}`),
    ].sort(),
  );
}
