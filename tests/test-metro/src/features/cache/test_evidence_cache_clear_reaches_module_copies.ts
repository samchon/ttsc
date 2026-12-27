import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import { WORKER_TRANSFORM_EVIDENCE_KEY } from "../../../../../packages/metro/src/core/transformEvidence";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that clearing one Metro store reaches every adapter copy (#3567).
 *
 * 1. Load a second copy of the pack writer over the same backing store.
 * 2. Clear through that copy while two stores have pending writes.
 * 3. Clear through the wrapper while the second copy has a fresh proof.
 * 4. Read the replacement pack through a cold reader.
 *
 * @evidence contracts/testing.md#behavioral-verification Distinct module URLs instantiate the pack writer twice. The real wrapper publishes a module and clears its backing store.
 * @evidence contracts/testing.md#independent-expectations Only the unrelated store may retain a pending write. A new reader must recover the original input after publication resumes.
 * @evidence contracts/testing.md#distinguishing-cases A queued publication and a completed proof cross the clear in opposite directions. The proof cannot expire on the fixed clock.
 * @evidence contracts/testing.md#execution-ownership This unit owns both memory stores and loads the second module in process without a worker or timer.
 */
export async function test_evidence_cache_clear_reaches_module_copies(): Promise<void> {
  const url = new URL(
    "../../../../../packages/metro/src/core/TransformFactStore.ts",
    import.meta.url,
  );
  url.search = "?second";
  const Second: typeof TransformFactStore = (await import(url.href))
    .TransformFactStore;
  assert.notEqual(Second, TransformFactStore);

  const ledger = new TestFailureLedger();
  const { createMemoryStore, evidence } = FactPackFixture;
  const shared = evidence("shared");
  await ledger.rowAsync("pending publication", async () => {
    const raw = createMemoryStore();
    const other = createMemoryStore();
    const [store] = wrapCacheStores([raw], ".") as MetroCacheStore[];
    const pending = store!.set(Buffer.from("module"), {
      [WORKER_TRANSFORM_EVIDENCE_KEY]: shared,
    });
    const unrelated = new TransformFactStore(other).write(shared);
    new Second(raw).clear();
    raw.clear();
    await pending;
    const stored = await unrelated;
    assert.equal(
      raw.entries.size,
      0,
      "a pending Metro write survived another module's clear",
    );
    assert.deepEqual(await new Second(other).read(stored), shared);
  });

  await ledger.rowAsync("warm proof", async () => {
    const raw = createMemoryStore();
    const [store] = wrapCacheStores([raw], ".") as MetroCacheStore[];
    const writer = new Second(raw, () => 0);
    await writer.write(shared);
    await store!.clear!();
    const stored = await writer.write(shared);
    assert.deepEqual(
      await new TransformFactStore(raw).read(stored),
      shared,
      "a warm Metro proof survived another module's clear",
    );
  });
  ledger.throwIfFailed("Metro clears across module copies");
}
