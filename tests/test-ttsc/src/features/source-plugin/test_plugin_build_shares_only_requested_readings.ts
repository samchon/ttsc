import assert from "node:assert/strict";
import path from "node:path";

import type { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { SourceBuildCachePreparation } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCachePreparation";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies that one host publishes only its own successful readings (#3248).
 *
 * 1. Seed three load maps with 128 unrelated keys.
 * 2. Observe iteration and publication during a build and a hit.
 * 3. Reject an unsafe sibling cache and check a failed build publishes nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Supplied maps count the host's actual entry traversals and writes. A real cache supplies the second binary.
 * @evidence contracts/testing.md#independent-expectations Only one module enters the key. Sibling source names still participate in placement checks.
 * @evidence contracts/testing.md#distinguishing-cases Copying whole maps, filling them on a failure or trusting a stale placement each violates a separate assertion.
 * @evidence contracts/testing.md#execution-ownership The fixture owns its SDK, cache and sources. The authored Go tool answers in process.
 */
export function test_plugin_build_shares_only_requested_readings(): void {
  const fixture = new SourceBuildFixture();
  class Readings<T> extends Map<string, T> {
    walks = 0;
    writes: string[] = [];
    override [Symbol.iterator]() {
      ++this.walks;
      return super[Symbol.iterator]();
    }
    override set(key: string, value: T): this {
      this.writes.push(key);
      return super.set(key, value);
    }
  }
  const sourceDigests = new Readings<string>();
  const environmentDigests = new Readings<string>();
  const environmentWitnesses =
    new Readings<PluginBuildEnvironmentWitness.Record>();
  const readings = { sourceDigests, environmentDigests, environmentWitnesses };
  for (let i = 0; i < 128; ++i) {
    const key = path.join(fixture.root, "idle-" + i);
    sourceDigests.set(key, "source");
    environmentDigests.set(key, "environment");
    environmentWitnesses.set(key, new Map());
  }
  for (const map of Object.values(readings)) map.writes.length = 0;
  const binary = fixture.build(readings);
  for (const map of Object.values(readings)) {
    assert.equal(map.walks, 0, "copied unrelated load readings");
    assert.deepEqual(map.writes, [fixture.source]);
    map.writes.length = 0;
  }
  assert.equal(fixture.build(readings), binary);
  assert.equal(fixture.builds, 1);
  for (const map of Object.values(readings)) {
    assert.equal(map.walks, 0);
    assert.deepEqual(map.writes, []);
  }

  const cache = new SourceBuildCachePreparation({
    cacheDir: fixture.cacheDir,
    projectRoot: fixture.root,
    env: fixture.env,
  });
  const sources = cache.sourceDigests;
  assert.equal(fixture.build({ cache, sourceDigests: sources }), binary);
  sources.set(fixture.cacheDir, "another host");
  assert.throws(
    () => fixture.build({ cache, sourceDigests: sources }),
    /lies inside the plugin source/,
  );
  const failed = new Map([[fixture.cacheDir, "another host"]]);
  assert.throws(
    () => fixture.build({ sourceDigests: failed }),
    /lies inside the plugin source/,
  );
  assert.equal(failed.size, 1);
}
