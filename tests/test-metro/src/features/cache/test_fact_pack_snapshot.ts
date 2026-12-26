import assert from "node:assert/strict";

import { TransformFactStore } from "../../../../../packages/metro/src/core/TransformFactStore";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that Metro shares the immutable facts identified by a pack.
 *
 * 1. Change the producer's evidence before the queued pack reaches its store.
 * 2. Compare the warm and cold answers with independently constructed facts.
 * 3. Change the backing value and try to edit the shared answer.
 * 4. Remove the references and environment from an entry during a cold read.
 *
 * @evidence contracts/testing.md#behavioral-verification The real pack writer and two readers share only a memory store.
 * @evidence contracts/testing.md#independent-expectations The original file, input identity and variable digest must survive each mutation.
 * @evidence contracts/testing.md#distinguishing-cases A pending write, a borrowed store value and a returned fact each have a different owner. Repeated reads must preserve fact identity.
 * @evidence contracts/testing.md#execution-ownership This unit controls the memory store and the producer. It uses no processes, filesystem or clock.
 */
export async function test_fact_pack_snapshot(): Promise<void> {
  const raw = FactPackFixture.createMemoryStore();
  const writer = new TransformFactStore(raw);
  const source = FactPackFixture.evidence("original");
  const expected = FactPackFixture.evidence("original");
  const environment = { MODE: "a".repeat(64) };
  const pending = writer.write({ ...source, environment });
  Object.assign(source.inputs[0]!.evidence!, { identity: "changed" });
  environment.MODE = "b".repeat(64);
  const stored = await pending;
  const original = { ...expected, environment: { MODE: "a".repeat(64) } };
  assert.deepEqual(await writer.read(stored), original, "producer mutation");

  const key = Object.keys(stored.facts)[0]!;
  const borrowed = JSON.parse(raw.entries.get(key)!);
  const reader = new TransformFactStore({ ...raw, get: () => borrowed });
  const cold = await reader.read(stored);
  assert.deepEqual(cold, original);
  borrowed.unstable_ttscMetroFacts[0].evidence.identity = "changed";
  const fact = cold!.inputs[0]!;
  assert.equal(Reflect.set(fact.evidence!, "identity", "changed"), false);
  Reflect.set(cold!.environment, "MODE", "changed");
  const warm = await reader.read(stored);
  assert.deepEqual(warm, original);
  assert.equal(warm!.inputs[0], fact);
  const wholeEnvironment = "c".repeat(64);
  const entry = { ...stored, wholeEnvironment };
  const reading = new TransformFactStore(raw).read(entry);
  entry.facts[key]!.length = 0;
  Reflect.deleteProperty(entry.environment, "MODE");
  Reflect.set(entry, "wholeEnvironment", null);
  assert.deepEqual(await reading, { ...original, wholeEnvironment });
}
