import assert from "node:assert/strict";

import { dependencyCacheKey } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyCacheKey";
import { selectRuntimePluginPolicy } from "../../../../../packages/ttsc/src/launcher/internal/runtime/selectRuntimePluginPolicy";

/**
 * Verifies runtime builds retain disabled plugin policy across project
 * boundaries and cannot reuse a generation compiled with enabled discovery.
 *
 * The entry's no-plugins policy also governs dependency and isolated-root
 * builds. Descriptor evaluation independently disables loading to prevent
 * self-hosting. Their selected policy must distinguish otherwise identical
 * cache requests.
 *
 * 1. Select ordinary, disabled-run and descriptor policies without mutating
 *    manifests.
 * 2. Compare equal-policy requests and requests that differ only in plugin policy.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual policy selector preserves disabled manifests regardless of position and descriptor selection without modifying supplied objects; the actual key distinguishes enabled and disabled compilation identities while preserving equivalent requests.
 * @evidence contracts/testing.md#independent-expectations A run disabling plugins must prevent later loading, while ordinary runs retain project discovery. Emission with and without transforms is not equivalent work, so literal false/undefined expectations and key inequality follow from those contracts rather than snapshots.
 * @evidence contracts/testing.md#distinguishing-cases Empty and multiple ordinary manifests permit discovery; disabled manifests first, middle and last block it, and descriptor mode blocks both empty and disabled populations. Equal selected policy shares keys across manifest order, and the two policies do not.
 * @evidence contracts/testing.md#execution-ownership This named source unit calls the authored selection and cache-key operations directly. No runtime hook installation, compiler, native artifact, global replacement or filesystem fixture is required.
 */
export function test_runtime_plugin_policy_preserves_disabled_runs_and_cache_identity(): void {
  const ordinary: Readonly<{ plugins?: false }> = Object.freeze({});
  const disabled = Object.freeze({ plugins: false as const });
  const populations = [
    [],
    [ordinary],
    [ordinary, ordinary],
    [disabled, ordinary, ordinary],
    [ordinary, disabled, ordinary],
    [ordinary, ordinary, disabled],
  ].map((population) => Object.freeze(population));
  const expected = [undefined, undefined, undefined, false, false, false];
  for (let index = 0; index < populations.length; ++index) {
    const population = populations[index]!;
    const before = population.slice();
    assert.equal(selectRuntimePluginPolicy(population, false), expected[index]);
    assert.equal(selectRuntimePluginPolicy(population, true), false);
    assert.deepEqual(population, before);
    assert.equal(ordinary.plugins, undefined);
    assert.equal(disabled.plugins, false);
  }

  const key = (plugins: false | undefined): string =>
    dependencyCacheKey("project/tsconfig.json", {
      compilerIdentity: "compiler-a",
      descriptorLoad: false,
      plugins,
    });
  assert.notEqual(key(undefined), key(false));
  const disabledFirst = selectRuntimePluginPolicy(populations[3]!, false);
  const disabledLast = selectRuntimePluginPolicy(populations[5]!, false);
  assert.equal(key(disabledFirst), key(disabledLast));
}
