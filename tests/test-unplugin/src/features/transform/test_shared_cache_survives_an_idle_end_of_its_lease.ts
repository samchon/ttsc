import assert from "node:assert/strict";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TtscTransformPredecessors } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformPredecessors";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { sharedBuildTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/sharedBuildTransformCache";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a build that acquires a cache again after its idle end shares it
 * with every later build, and that a predecessor is judged by its folders too.
 *
 * An owner may keep the lease while the registry has already let the cache go.
 * A second cache under the same key would compile the project twice. A program
 * that gained a folder is another program, even if each known file is equal.
 *
 * 1. Let the grace of an unused cache end, acquire its lease and ask for the key.
 * 2. Record one generation twice, and certify it after its project gained a
 *    folder.
 *
 * @evidence contracts/testing.md#behavioral-verification The registry, the lease and the predecessor store run as builds use them.
 * @evidence contracts/testing.md#independent-expectations One key has one live cache, and a set of folders that grew is not the recorded set.
 * @evidence contracts/testing.md#distinguishing-cases An unused cache is replaced after its grace, and an acquired one is not. Equal folders certify and an added one invalidates.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a supplied timer. Nothing waits and no compiler runs.
 */
export function test_shared_cache_survives_an_idle_end_of_its_lease(): void {
  const key = "test_shared_cache_survives_an_idle_end_of_its_lease";
  let elapse: (() => void) | undefined;
  const share = () =>
    sharedBuildTransformCache(key, createTtscTransformCache, {
      setTimeout: (callback) => {
        elapse = callback;
        return { unref: () => undefined } as unknown as NodeJS.Timeout;
      },
      clearTimeout: () => (elapse = undefined),
    });
  const first = share();
  assert.equal(share(), first);
  elapse!();
  first.lease.acquire();
  assert.equal(share(), first, "the acquired cache is the shared one again");
  first.lease.release();
  elapse!();
  const second = share();
  assert.notEqual(second, first, "nobody held the first one");
  elapse!();

  const fixture = createCachedDeliveryUnitFixture();
  try {
    const root = fixture.good.projectRoot;
    const folder = { path: root, relevant: true, signature: "same" };
    const recorded: TtscCachedProjectTransform = {
      ...fixture.good,
      projectDirectories: [folder],
    };
    for (let time = 0; time < 2; ++time) {
      TtscTransformPredecessors.record(fixture.cache, key, recorded);
      assert.equal(TtscTransformPredecessors.get(fixture.cache, key), recorded);
    }
    const certify = (added: string[]) =>
      TtscTransformPredecessors.certify(
        recorded,
        {
          complete: true,
          directoryComplete: true,
          hashes: recorded.inputHashes,
          projectDirectories: [
            folder,
            ...added.map((name) => ({
              ...folder,
              path: path.join(root, name),
            })),
          ],
        },
        root,
        undefined,
      );
    assert.deepEqual(certify([]), {
      previous: recorded.result,
      changed: [],
      complete: true,
    });
    assert.deepEqual(certify(["added"]), {
      previous: recorded.result,
      invalidate: true,
    });
    TtscTransformPredecessors.release(fixture.cache);
    assert.equal(TtscTransformPredecessors.get(fixture.cache, key), undefined);
  } finally {
    fixture.dispose();
  }
}
