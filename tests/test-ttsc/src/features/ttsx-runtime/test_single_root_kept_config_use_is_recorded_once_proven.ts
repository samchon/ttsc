import assert from "node:assert/strict";

import type { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { keptConfigBuild } from "../../../../../packages/ttsc/src/launcher/internal/keptConfigBuild";

/**
 * Verifies when a build through a kept single-root config records the config's
 * use.
 *
 * The cache collection removes a config unused past the entry age, and every
 * later run of its root then misses. A use recorded too early moves the
 * config's stamps under the build's own proof, which refuses the build.
 *
 * 1. Finish a build the store answered: used at once, and not when it failed.
 * 2. Leave a fresh build for parking: not used.
 * 3. Defer a fresh build: used when its publication finishes, not before.
 *
 * @evidence contracts/testing.md#behavioral-verification The production wiring receives the store's own callbacks in the order the store calls them, and a counter shows each recorded use.
 * @evidence contracts/testing.md#independent-expectations A collected config needs one use per proven build; a proof still running must see unmoved stamps.
 * @evidence contracts/testing.md#distinguishing-cases An answered build, a failed one, a build left for parking and a deferred one with an unfinished, an awaited and a finished step are separate.
 * @evidence contracts/testing.md#execution-ownership The case is pure and owns no file or process.
 */
export function test_single_root_kept_config_use_is_recorded_once_proven(): void {
  let used = 0;
  const kept = (runtime: Partial<Parameters<typeof keptConfigBuild>[0]>) => {
    used = 0;
    return keptConfigBuild(
      { directory: "store", runDir: "run", ...runtime },
      () => ++used,
    );
  };

  for (const route of [{ parkIn: "run" }, { defer: () => undefined }]) {
    const answered = kept(route);
    answered.completed(0);
    assert.equal(used, 1, "a restored or adopted build is proven");
    const failed = kept(route);
    failed.completed(2);
    assert.equal(used, 0, "a failed build proves nothing");
  }

  const parked = kept({ parkIn: "owner" });
  assert.equal(parked.options.runtimePublicationRunDir, "owner");
  parked.options.onRuntimePublicationParkRequest!();
  parked.completed(0);
  assert.equal(used, 0, "the run that adopts it records the use");

  const deferred: RuntimeBuildCache.Publication[] = [];
  const stored = kept({ defer: (publication) => deferred.push(publication) });
  const awaited = Promise.resolve();
  const steps = [false, awaited, true];
  stored.options.deferRuntimePublication!({
    abandon: () => undefined,
    step: () => steps.shift()!,
    park: () => undefined,
    request: () => undefined,
  });
  stored.completed(0);
  const observed = [used];
  for (const expected of [false, awaited, true]) {
    assert.equal(deferred[0]!.step(), expected);
    observed.push(used);
  }
  assert.deepEqual(observed, [0, 0, 0, 1]);
}
