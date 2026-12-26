import assert from "node:assert/strict";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import { WORKER_TRANSFORM_EVIDENCE_KEY } from "../../../../../packages/metro/src/core/transformEvidence";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies the pack writer cannot certify an unsupported worker record.
 *
 * 1. Publish empty worker records with the wrong version or field types.
 * 2. Offer a rejected record with an input that would require a pack.
 * 3. Round-trip a valid module with no transform inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The wrapped writer and reader share a serializing store. Its key count also detects orphan packs.
 * @evidence contracts/testing.md#independent-expectations Version one requires an input list and a map of digests. Only an absent optional digest means the worker omitted that check.
 * @evidence contracts/testing.md#distinguishing-cases Invalid worker records and valid empty evidence would look alike if encoding supplied missing fields or replaced the version.
 * @evidence contracts/testing.md#execution-ownership This unit owns a memory store and temporary root. No worker or external service runs.
 */
export async function test_evidence_cache_declines_invalid_worker_records(): Promise<void> {
  const raw = FactPackFixture.createMemoryStore();
  const [store] = wrapCacheStores(
    [raw],
    TestProject.tmpdir("ttsc-metro-worker-"),
  ) as MetroCacheStore[];
  const key = Buffer.from("module");
  const valid = FactPackFixture.evidence();
  for (const evidence of [
    { ...valid, version: 2 },
    { inputs: [], environment: {} },
    { version: 1, inputs: [] },
    { ...valid, environment: null },
    { ...valid, environment: [] },
    { ...valid, environment: { MODE: undefined } },
    { ...valid, wholeEnvironment: null },
    { ...valid, wholeEnvironment: "short" },
    { version: 1, environment: {} },
    { ...valid, inputs: {} },
    { ...valid, inputs: [null] },
    { ...valid, inputs: new Array(1) },
    { ...FactPackFixture.evidence("unused"), version: 3 },
  ]) {
    await store!.set(key, { [WORKER_TRANSFORM_EVIDENCE_KEY]: evidence });
    assert.equal(
      await store!.get(key),
      null,
      "published unsupported worker evidence",
    );
    assert.equal(raw.entries.size, 0);
  }
  const module = { [WORKER_TRANSFORM_EVIDENCE_KEY]: valid };
  await store!.set(key, module);
  assert.deepEqual(await store!.get(key), module);
  assert.equal(raw.entries.size, 1);
}
