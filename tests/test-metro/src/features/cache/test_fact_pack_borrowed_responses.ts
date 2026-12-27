import assert from "node:assert/strict";

import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that a cold Metro read captures each borrowed pack in time (#3567).
 *
 * 1. Publish two inputs in separate packs referenced by one result.
 * 2. Serve both packs through the same synchronous response object.
 * 3. Repeat the read without another request and compare an async store.
 *
 * @evidence contracts/testing.md#behavioral-verification The production pack reader requests two distinct digests from a serializing memory store.
 * @evidence contracts/testing.md#independent-expectations Both authored inputs must be returned in order. Only the first read needs the two store requests.
 * @evidence contracts/testing.md#distinguishing-cases The second synchronous request overwrites the first object's fields. A separate cold reader gets its answers through promises.
 * @evidence contracts/testing.md#execution-ownership This unit uses only in-memory responses and awaits every write and read.
 */
export async function test_fact_pack_borrowed_responses(): Promise<void> {
  const raw = FactPackFixture.createMemoryStore();
  const writer = new TransformFactStore(raw);
  await writer.write(FactPackFixture.evidence("first"));
  const pair = FactPackFixture.evidence("first", "second");
  const stored = await writer.write(pair);
  assert.equal(Object.keys(stored.facts).length, 2);

  const borrowed = {};
  let reads = 0;
  const reader = new TransformFactStore({
    ...raw,
    get(key) {
      ++reads;
      return Object.assign(borrowed, raw.get(key));
    },
  });
  assert.deepEqual(
    await reader.read(stored),
    pair,
    "the second Metro pack overwrote the first synchronous answer",
  );
  assert.equal(reads, 2);
  assert.deepEqual(await reader.read(stored), pair);
  assert.equal(reads, 2);

  const asynchronous = new TransformFactStore({
    ...raw,
    async get(key) {
      return raw.get(key);
    },
  });
  assert.deepEqual(await asynchronous.read(stored), pair);
}
