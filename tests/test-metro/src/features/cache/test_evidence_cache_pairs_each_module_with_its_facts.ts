import assert from "node:assert/strict";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that a reused result cannot substitute another module's output.
 *
 * 1. Replace the module's fields while the writer prepares its evidence.
 * 2. Overwrite the backing bytes of a key view during a separate write.
 * 3. Reuse a store's result after synchronous or promised delivery and check which
 *    output the environment authorizes.
 *
 * @evidence contracts/testing.md#behavioral-verification Real wrappers publish to a serializing store and validate the results against a supplied environment.
 * @evidence contracts/testing.md#independent-expectations The first key must hold the first output. Only a change of MODE can authorize the second.
 * @evidence contracts/testing.md#distinguishing-cases Replacing fields and changing key bytes independently expose either late copy. The read cases cover both store return types.
 * @evidence contracts/testing.md#execution-ownership The unit owns the keys, module records, store, temporary root and environment. Promise delivery orders the edits without a timer.
 */
export async function test_evidence_cache_pairs_each_module_with_its_facts(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-metro-entry-");
  const variables = { MODE: "a" };
  const wrap = (store: MetroCacheStore) =>
    (
      wrapCacheStores(
        [store],
        root,
        undefined,
        undefined,
        variables,
      ) as MetroCacheStore[]
    )[0]!;
  const raw = FactPackFixture.createMemoryStore();
  const wrapped = wrap(raw);
  const result = (mode: string) => ({
    output: [{ code: mode }],
    [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence([], { MODE: mode }),
  });
  const first = result("a");
  const second = result("b");
  const key = Buffer.from("module");
  const row = { ...first };
  const publication = wrapped.set(key, row);
  Object.assign(row, second);
  await publication;
  assert.deepEqual(
    await wrapped.get(key),
    first,
    "module changed during publication",
  );

  const bytes = Buffer.from("!one?");
  const writing = wrapped.set(bytes.subarray(1, 4), first);
  bytes.write("two", 1);
  await writing;
  assert.deepEqual(await wrapped.get(Buffer.from("one")), first);
  assert.equal(await raw.get(Buffer.from("two")), null);

  const otherKey = Buffer.from("other");
  await wrapped.set(otherKey, second);
  for (const promised of [false, true]) {
    const borrowed = (await raw.get(key)) as Record<string, unknown>;
    const other = await raw.get(otherKey);
    const reader = wrap({
      ...raw,
      get: () => (promised ? Promise.resolve(borrowed) : borrowed),
    });
    const pending = reader.get(key);
    if (promised) await Promise.resolve();
    Object.assign(borrowed, other);
    assert.deepEqual(await pending, first);
    assert.equal(await reader.get(otherKey), null);
    variables.MODE = "b";
    assert.deepEqual(await reader.get(otherKey), second);
    variables.MODE = "a";
  }
}
