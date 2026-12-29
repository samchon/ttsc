import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_CACHE_EPOCHS } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_CACHE_EPOCHS";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createPassOnlyDeliveryFixture } from "../../internal/transform-project-cache/createPassOnlyDeliveryFixture";

/**
 * Verifies a generation whose inputs could not be observed serves the first
 * deliveries of its own pass, and nothing else.
 *
 * One compile answers for the whole project, so its modules may share it while
 * the pass lasts. Nobody can tell later whether it still holds.
 *
 * 1. Deliver two modules in one pass, and assert both take the one generation, the
 *    host's cache is withdrawn for each, and no project record is written.
 * 2. Ask for a first delivery, and for each request that the pass does not cover.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc delivers both modules, and selectCachedGenerationAction answers for each further request.
 * @evidence contracts/testing.md#independent-expectations The generation and its output are written by the test. Two deliveries need two withdrawals, and a request outside the pass needs a new compile.
 * @evidence contracts/testing.md#distinguishing-cases A first against a repeated delivery, this pass against a later and an unknown one, a recorded against an unrecorded module, and a stable against a volatile or changed one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler, watch or host runs; the number of compiles of Bun belongs to test_e2e_bun_batch.
 */
export async function test_incomplete_local_generations_share_only_an_explicit_pass(): Promise<void> {
  const fixture = createPassOnlyDeliveryFixture();
  const { cache, file, key, sibling, source } = fixture;
  const ledger = new TestFailureLedger();
  const delivered = fixture.generation();
  try {
    await ledger.rowAsync("two modules of one pass", async () => {
      const owner = Promise.resolve(delivered);
      let withdrawals = 0;
      let registrations = 0;
      cache.set(key, owner);
      for (const module of [file, sibling]) {
        const output = await fixture.api.transformTtsc(
          module,
          source,
          fixture.options,
          undefined,
          cache,
          {
            watching: false,
            markVolatile: () => void ++withdrawals,
            project: {
              watching: false,
              toolDirectory: path.join(delivered.projectRoot, ".ttsc"),
              register: () => void ++registrations,
            },
          },
        );
        assert.equal(output?.code, fixture.code);
        assert.equal(cache.get(key), owner, "the generation stays");
      }
      assert.equal(withdrawals, 2, "the host keeps neither output");
      assert.equal(registrations, 0, "no later process may take it");
    });

    const pass = TRANSFORM_CACHE_EPOCHS.get(cache);
    beginTtscTransformBuild(cache);
    const later = TRANSFORM_CACHE_EPOCHS.get(cache);
    const fresh = fixture.generation;
    const stable = fresh();
    const volatile = {
      ...stable,
      result: { ...stable.result, volatile: ["src/other.ts"] },
    };
    for (const [name, module, epoch, cached, action] of [
      ["a first delivery", sibling, pass, fresh(), "serve"],
      ["a repeated delivery", file, pass, delivered, "capture"],
      ["the next pass", sibling, later, fresh(), "capture"],
      ["a delivery without a pass", sibling, undefined, fresh(), "capture"],
      [
        "a module it does not know",
        path.join(delivered.projectRoot, "src", "unrecorded.ts"),
        pass,
        fresh(),
        "capture",
      ],
      [
        "a generation without the permission",
        sibling,
        pass,
        { ...fresh(), authority: GenerationAuthority.FRESH_SINGLE },
        "capture",
      ],
      ["a volatile module", sibling, pass, volatile, "capture"],
    ] as const)
      ledger.row(name, () => {
        const generation = Promise.resolve(cached);
        cache.set(key, generation);
        assert.equal(
          selectCachedGenerationAction({
            cache,
            cached,
            environment: {},
            epoch,
            file: module,
            generation,
            key,
            source,
          }),
          action,
        );
        assert.equal(cache.has(key), action === "serve");
      });
    ledger.row("a changed module", () => {
      fs.writeFileSync(sibling, "changed");
      const cached = fresh();
      assert.equal(
        selectCachedGenerationAction({
          cache,
          cached,
          environment: {},
          epoch: pass,
          file: sibling,
          generation: Promise.resolve(cached),
          key,
          source: "changed",
        }),
        "capture",
      );
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the deliveries of an unobserved generation");
}
