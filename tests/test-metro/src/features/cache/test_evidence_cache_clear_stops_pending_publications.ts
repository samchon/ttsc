import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import { WORKER_TRANSFORM_EVIDENCE_KEY } from "../../../../../packages/metro/src/core/transformEvidence";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that no pending module publication starts a write after clear.
 *
 * 1. Clear before the first continuation with and without a queued pack.
 * 2. Clear through another wrapper while the raw store holds a pack
 *    acknowledgement.
 * 3. Publish a replacement and settle the earlier request.
 * 4. Clear through a separate wrapper of the raw store and reuse a prior fact.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual wrappers write to a memory store that records bytes before returning a deferred acknowledgement.
 * @evidence contracts/testing.md#independent-expectations A clear leaves no bytes until the new module is written. Its payload is the only current one.
 * @evidence contracts/testing.md#distinguishing-cases Empty evidence, a queued pack, and an accepted but unacknowledged pack cross different continuation points.
 * @evidence contracts/testing.md#execution-ownership One unit controls the acknowledgement with promises. No clocks, tasks or external stores are needed.
 */
export async function test_evidence_cache_clear_stops_pending_publications(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-metro-clear-");
  const key = Buffer.from("same-module");
  const wrap = (store: MetroCacheStore, permission?: boolean) =>
    (wrapCacheStores([store], root, permission) as MetroCacheStore[])[0]!;
  const moduleValue = (payload: string, ...files: string[]) => ({
    payload,
    [WORKER_TRANSFORM_EVIDENCE_KEY]: FactPackFixture.evidence(...files),
  });
  for (const files of [[], ["queued"]])
    await ledger.rowAsync(files[0] ?? "empty", async () => {
      const raw = FactPackFixture.createMemoryStore();
      const store = wrap(raw);
      const previous = store.set(key, moduleValue("old", ...files));
      await store.clear!();
      await previous;
      assert.equal(raw.entries.size, 0);
    });
  for (const files of [[], ["queued"]])
    await ledger.rowAsync("independent " + (files[0] ?? "empty"), async () => {
      const raw = FactPackFixture.createMemoryStore();
      const other = FactPackFixture.createMemoryStore();
      const before = wrap(raw).set(key, moduleValue("old", ...files));
      const unaffected = wrap(other).set(key, moduleValue("unrelated"));
      await wrap(raw).clear!();
      await Promise.all([before, unaffected]);
      assert.equal(raw.entries.size, 0, "independent clear");
      assert.deepEqual(await wrap(other).get(key), moduleValue("unrelated"));
    });
  await ledger.rowAsync("retired proof", async () => {
    const raw = FactPackFixture.createMemoryStore();
    const writer = wrap(raw);
    await writer.set(key, moduleValue("old", "file"));
    const oldKeys = [...raw.entries.keys()].sort();
    assert.equal(oldKeys.length, 2);
    await wrap(raw).clear!();
    await writer.set(key, moduleValue("current", "file"));
    assert.deepEqual([...raw.entries.keys()].sort(), oldKeys);
  });
  await ledger.rowAsync("accepted", async () => {
    const raw = FactPackFixture.createMemoryStore();
    const accepted = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    const first = wrap({
      ...raw,
      set(name, value) {
        raw.set(name, value);
        if (!name.equals(key)) {
          accepted.resolve();
          return pending.promise;
        }
        return undefined;
      },
    });
    const next = wrap(first, true);
    const old = first.set(key, moduleValue("old", "file"));
    await accepted.promise;
    try {
      await next.clear!();
      await next.set(key, moduleValue("current"));
    } finally {
      pending.resolve();
      await old;
    }
    assert.deepEqual(await wrap(raw).get(key), moduleValue("current"));
  });
  await ledger.rowAsync("restoring a missing pack", async () => {
    const raw = FactPackFixture.createMemoryStore();
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<null>();
    let now = 0;
    const facts = new TransformFactStore(
      {
        ...raw,
        get() {
          started.resolve();
          return pending.promise;
        },
      },
      () => now,
    );
    const shared = FactPackFixture.evidence("shared");
    await facts.write(shared);
    now = 1000;
    const old = facts.write(shared);
    await started.promise;
    facts.clear();
    raw.clear();
    pending.resolve(null);
    await old;
    assert.equal(raw.entries.size, 0);
  });
  ledger.throwIfFailed("a module write crossed a cache clear");
}
