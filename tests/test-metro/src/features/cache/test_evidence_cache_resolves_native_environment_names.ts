import assert from "node:assert/strict";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
  validateTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import {
  compilerEnvironment,
  resolveCompilerEnvironment,
} from "../../../../../packages/unplugin/src/api";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";

/**
 * Verifies that named Metro evidence uses the effective native spelling.
 *
 * 1. Store an absent read and a read of an empty value.
 * 2. Supply a lowercase alias, then add and remove the winning spelling.
 * 3. Validate the same reads, and a digest of the whole environment, by the rule
 *    of each system.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads pass through the real wrapper and encoded memory store with a supplied environment.
 * @evidence contracts/testing.md#independent-expectations Lowercase mode supplies MODE on Windows only. The uppercase spelling wins on both systems.
 * @evidence contracts/testing.md#distinguishing-cases Empty, absent and two aliases separate stale hits from unnecessary misses.
 * @evidence contracts/testing.md#execution-ownership A single unit owns its memory store and temporary root and starts no Metro process.
 */
export async function test_evidence_cache_resolves_native_environment_names(): Promise<void> {
  const variables: NodeJS.ProcessEnv = { mode: "" };
  const [store] = wrapCacheStores(
    [FactPackFixture.createMemoryStore()],
    TestProject.tmpdir("ttsc-metro-env-"),
    undefined,
    undefined,
    variables,
  ) as MetroCacheStore[];
  const absent = Buffer.from("absent");
  const empty = Buffer.from("empty");
  for (const [key, MODE] of [
    [absent, null],
    [empty, ""],
  ] as const)
    await store!.set(key, {
      [WORKER_TRANSFORM_EVIDENCE_KEY]: buildTransformEvidence([], { MODE }),
    });
  const hits = async () =>
    Promise.all(
      [absent, empty].map(async (key) => (await store!.get(key)) !== null),
    );
  const expected = process.platform === "win32" ? [false, true] : [true, false];
  assert.deepEqual(await hits(), expected);
  variables.MODE = "other";
  assert.deepEqual(await hits(), [false, false]);
  delete variables.MODE;
  assert.deepEqual(await hits(), expected);

  const ledger = new TestFailureLedger();
  for (const platform of ["win32", "linux"] as const) {
    ledger.row(`platform ${platform}`, () => {
      const windows = platform === "win32";
      const holds = (
        evidence: ReturnType<typeof buildTransformEvidence>,
        variables: NodeJS.ProcessEnv,
      ): boolean =>
        validateTransformEvidence(evidence, {
          environment: new Map(),
          membership: () => assert.fail("no project is named"),
          observe: () => assert.fail("no file is named"),
          platform,
          variables,
          verdicts: new Map(),
        });
      const read = (value: string | null) =>
        buildTransformEvidence([], { mode: value }, false, undefined, platform);
      assert.deepEqual(
        Object.keys(read("").environment),
        [windows ? "MODE" : "mode"],
        platform,
      );
      assert.equal(holds(read("a"), { mode: "a" }), true, platform);
      assert.equal(holds(read(null), {}), true, platform);
      assert.equal(holds(read("a"), { MODE: "a" }), windows, platform);
      assert.equal(holds(read("a"), { MODE: "b", mode: "a" }), !windows);
      const whole = buildTransformEvidence(
        [],
        undefined,
        false,
        compilerEnvironment.whole(
          resolveCompilerEnvironment(undefined, { MODE: "b", mode: "a" }),
          platform,
        ),
        platform,
      );
      assert.equal(holds(whole, { MODE: "b", mode: "a" }), true, platform);
      assert.equal(holds(whole, { MODE: "b", mode: "" }), windows, platform);
    });
  }
  ledger.throwIfFailed("native environment name resolution");
}
