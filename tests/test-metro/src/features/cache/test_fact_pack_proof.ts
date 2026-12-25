import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies a slow store receives one check for a shared pack (#2999).
 *
 * 1. Load a pack in a fresh reader and immediately reuse it.
 * 2. Hold a check across its former deadline and join a second write.
 * 3. Check both sides of the deadline measured from the answer.
 *
 * @evidence contracts/testing.md#behavioral-verification Counts reads made by real pack loads and writes with a deferred store response.
 * @evidence contracts/testing.md#independent-expectations A verified load proves presence. An unanswered request supplies no start time for the one second of reuse.
 * @evidence contracts/testing.md#distinguishing-cases Separates a cold load, an in-flight check, 999 ms of reuse and expiry at 1000 ms. The store recovery unit covers refusal.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. A supplied clock and promise control the store without sleeping.
 */
export async function test_fact_pack_proof(): Promise<void> {
  const { createMemoryStore, evidence } = FactPackFixture;
  const ledger = new TestFailureLedger();
  const raw = createMemoryStore();
  const shared = evidence("shared");
  const stored = await new TransformFactStore(raw).write(shared);
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  let now = 0;
  let reads = 0;
  const reader = new TransformFactStore(
    {
      ...raw,
      async get(key) {
        ++reads;
        if (now >= 1000) {
          started.resolve();
          await pending.promise;
        }
        return raw.get(key);
      },
    },
    () => now,
  );
  assert.deepEqual(await reader.read(stored), shared);
  await reader.write(shared);
  ledger.row("cold load", () => assert.equal(reads, 1));
  reads = 0;
  now = 1000;
  const first = reader.write(shared);
  await started.promise;
  now = 2000;
  const second = reader.write(shared);
  await new Promise((resolve) => setImmediate(resolve));
  ledger.row("in flight", () => assert.equal(reads, 1));
  now = 3000;
  pending.resolve();
  await Promise.all([first, second]);
  reads = 0;
  now = 3999;
  await reader.write(shared);
  ledger.row("still current", () => assert.equal(reads, 0));
  now = 4000;
  await reader.write(shared);
  ledger.row("expired", () => assert.equal(reads, 1));
  ledger.throwIfFailed("fact pack proof lifetime");
}
