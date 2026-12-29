import assert from "node:assert/strict";
import path from "node:path";

import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createPassOnlyDeliveryFixture } from "../../internal/transform-project-cache/createPassOnlyDeliveryFixture";

/**
 * Verifies an answer whose inputs could not be observed goes only to a host
 * that does not watch and can withdraw it from its own cache.
 *
 * Another host would keep the output, and no event would ever tell it that the
 * output is old.
 *
 * 1. Offer the answer to hosts that miss the ability, watch, or contradict
 *    themselves.
 * 2. Let the withdrawal fail, and the registration of an input.
 * 3. Assert the reason in each case, and that no generation is kept.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscGenerationProof.admitFreshOnly judges each host, and transformTtsc passes on the failure of a registration.
 * @evidence contracts/testing.md#independent-expectations Each host is written with what it lacks. A failure that the host threw has to come back as the same object.
 * @evidence contracts/testing.md#distinguishing-cases No host, one without the ability, a watching one, one whose project watches although it does not, and one that fails. The host that is served is the one of test_incomplete_local_generations_share_only_an_explicit_pass.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler, watch or host runs.
 */
export async function test_an_unobserved_answer_needs_a_host_that_withdraws_it(): Promise<void> {
  const fixture = createPassOnlyDeliveryFixture();
  const { cache, key } = fixture;
  const failure = new Error("the host refused");
  const ledger = new TestFailureLedger();
  try {
    for (const [name, hooks, refused] of [
      ["no host", undefined, /explicitly nonwatching/],
      ["a host that tells nothing", {}, /explicitly nonwatching/],
      [
        "a host that cannot withdraw",
        { watching: false },
        /explicitly nonwatching/,
      ],
      [
        "a watching host",
        { watching: true, markVolatile: () => {} },
        /explicitly nonwatching/,
      ],
      [
        "a host whose project watches",
        {
          watching: false,
          markVolatile: () => {},
          project: {
            watching: true,
            toolDirectory: path.join(fixture.good.projectRoot, ".ttsc"),
            register: () => {},
          },
        },
        /explicitly nonwatching/,
      ],
      [
        "a withdrawal that fails",
        {
          watching: false,
          markVolatile: () => {
            throw failure;
          },
        },
        (error: unknown) => error === failure,
      ],
    ] as [
      string,
      TtscTransformHooks | undefined,
      RegExp | ((error: unknown) => boolean),
    ][])
      ledger.row(name, () => {
        const cached = fixture.generation();
        const generation = Promise.resolve(cached);
        cache.set(key, generation);
        assert.throws(
          () =>
            TtscGenerationProof.admitFreshOnly(
              cached,
              cache,
              key,
              generation,
              1,
              hooks,
            ),
          refused,
        );
        assert.equal(cache.has(key), false, "the generation is given up");
      });
    await ledger.rowAsync("a registration that fails", async () => {
      cache.set(key, Promise.resolve(fixture.generation()));
      await assert.rejects(
        fixture.api.transformTtsc(
          fixture.sibling,
          fixture.source,
          fixture.options,
          undefined,
          cache,
          {
            watching: false,
            markVolatile: () => {},
            addWatchFile: () => {
              throw failure;
            },
          },
        ),
        (error) => error === failure,
      );
      assert.equal(cache.has(key), false, "the generation is given up");
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the hosts of an unobserved answer");
}
