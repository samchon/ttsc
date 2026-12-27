import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/api";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that rewrapping a store uses the newly supplied validation inputs.
 *
 * 1. Store a file witness and a named variable under the first context.
 * 2. Replace each context input independently and return to the first one.
 *
 * @evidence contracts/testing.md#behavioral-verification A wrapped store reads an encoded module through the actual validator under each new context.
 * @evidence contracts/testing.md#independent-expectations A changed variable or new file bytes invalidate the old module. Reverting both restores the hit.
 * @evidence contracts/testing.md#distinguishing-cases Identical explicit inputs and an omitted context preserve wrapper identity. A replacement must take effect without stacking old validation.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary file, a memory store and two supplied views. No process state changes.
 */
export async function test_evidence_cache_rewrap_uses_the_new_context(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-metro-rewrap-");
  const file = path.join(root, "input.txt");
  fs.writeFileSync(file, "before");
  const baseline = captureWatchInputBaseline(file, undefined, {});
  assert.ok(baseline);
  const raw = FactPackFixture.createMemoryStore();
  const wrap = (
    store: MetroCacheStore,
    environment?: NodeJS.ProcessEnv,
    filesystem?: typeof DEFAULT_FILESYSTEM_OPERATIONS,
  ) =>
    (
      wrapCacheStores(
        [store],
        root,
        undefined,
        filesystem,
        environment,
      ) as MetroCacheStore[]
    )[0]!;
  const original = { MODE: "a" };
  const first = wrap(raw, original, DEFAULT_FILESYSTEM_OPERATIONS);
  const key = Buffer.from("rewrap");
  await first.set(key, {
    [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence(
      [
        {
          file,
          evidence: {
            identity: baseline.identity,
            missing: false,
            state: { codec: "host", hash: baseline.hostHash },
          },
        },
      ],
      original,
    ),
  });
  assert.notEqual(await first.get(key), null);
  assert.equal(wrap(first), first);
  assert.equal(wrap(first, original, DEFAULT_FILESYSTEM_OPERATIONS), first);
  const changed = wrap(first, { MODE: "b" }, DEFAULT_FILESYSTEM_OPERATIONS);
  assert.equal(await changed.get(key), null);
  const edited = wrap(first, original, {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    readFile: () => Buffer.from("after"),
  });
  assert.equal(await edited.get(key), null);
  for (const prior of [changed, edited])
    assert.notEqual(
      await wrap(prior, original, DEFAULT_FILESYSTEM_OPERATIONS).get(key),
      null,
    );
}
