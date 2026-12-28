import assert from "node:assert/strict";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies two adoptions at once leave one use marker of their identity.
 *
 * A marker keeps a state from every prune, and a process uses the last state of
 * a project alone. An adoption that looks for the older marker before that one
 * is written would leave both, and the store would keep the older state for as
 * long as the process runs.
 *
 * 1. Publish two states of one identity.
 * 2. Adopt both at once.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims adopt at once, and the marker files of the store are counted.
 * @evidence contracts/testing.md#independent-expectations One process that uses one identity owes one marker, whichever adoption ends last.
 * @evidence contracts/testing.md#distinguishing-cases Both states are adopted, so neither marker is missing because its claim compiled.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The markers of worker threads are owned by test_shared_compile_isolates_worker_markers.
 */
export async function test_concurrent_adoptions_leave_one_use_of_an_identity(): Promise<void> {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const states = ["1".repeat(32), "2".repeat(32)];
  for (const state of states) await store.publish(identity, state);
  const claims = await Promise.all(
    states.map((state) => store.adopt(identity, state)),
  );
  for (const claim of claims) if (claim?.kind === "compile") claim.release();
  assert.deepEqual(
    claims.map((claim) => claim?.kind),
    ["adopt", "adopt"],
  );
  assert.equal(
    store
      .uses()
      .filter(
        (marker) =>
          marker.startsWith(`${identity}-`) &&
          marker.split(/[._]/).at(-1) === ProcessOwner.name(),
      ).length,
    1,
  );
}
