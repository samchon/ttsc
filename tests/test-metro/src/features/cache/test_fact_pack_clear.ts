import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies a clear separates pending writes from subsequent results (#2998).
 *
 * 1. Clear a queued batch before its first store call.
 * 2. Clear between the store taking a pack and acknowledging it.
 * 3. Reject an old write while a replacement of the same fact waits.
 *
 * @evidence contracts/testing.md#behavioral-verification Uses the store's clear, write and read operations across controlled acknowledgements.
 * @evidence contracts/testing.md#independent-expectations Cleared bytes cannot answer a read. Only the replacement supplies the new fact and a third write must reuse it.
 * @evidence contracts/testing.md#distinguishing-cases Queued, accepted and rejected writes exercise open batch ownership, publication and failure cleanup separately.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns each in-memory store and releases its promises without a timer or host.
 */
export async function test_fact_pack_clear(): Promise<void> {
  const { createMemoryStore, evidence } = FactPackFixture;
  const ledger = new TestFailureLedger();
  const shared = evidence("shared");
  await ledger.rowAsync("queued", async () => {
    const raw = createMemoryStore();
    const store = new TransformFactStore(raw);
    const old = store.write(evidence("old"));
    store.clear();
    raw.clear();
    const current = store.write(shared);
    const [before, after] = await Promise.all([old, current]);
    assert.notDeepEqual(Object.keys(before.facts), Object.keys(after.facts));
    assert.deepEqual(await new TransformFactStore(raw).read(after), shared);
  });

  for (const outcome of ["success", "failure"] as const)
    await ledger.rowAsync(outcome, async () => {
      const raw = createMemoryStore();
      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<void>();
      let writes = 0;
      const store = new TransformFactStore(
        {
          ...raw,
          set(key, value) {
            raw.set(key, value);
            if (++writes === 1) {
              started.resolve();
              return pending.promise;
            }
            return undefined;
          },
        },
        () => 0,
      );
      const old = store.write(shared);
      await started.promise;
      store.clear();
      raw.clear();
      if (outcome === "success") {
        pending.resolve();
        assert.equal(await store.read(await old), undefined);
      } else {
        const replacement = store.write(shared);
        pending.reject(new Error("refused"));
        await assert.rejects(old, /refused/);
        await replacement;
      }
      const stored = await store.write(shared);
      assert.deepEqual(await new TransformFactStore(raw).read(stored), shared);
      assert.equal(writes, 2);
    });
  ledger.throwIfFailed("fact pack writes at clear");
}
