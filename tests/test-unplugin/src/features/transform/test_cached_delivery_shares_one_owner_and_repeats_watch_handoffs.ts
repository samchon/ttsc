import assert from "node:assert/strict";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies the modules of a project share one generation, before and after it
 * is ready, and that each delivery hands over its inputs again.
 *
 * A bundler asks for many modules at once, and forgets the inputs of a module
 * when it asks for it again. A compile for each request, or inputs that are
 * told only once, would cost a build its time or a watch its events.
 *
 * 1. Ask for two host wrappers while the generation is not ready.
 * 2. Ask for six modules, let the generation become ready, and ask again.
 * 3. Deliver a module whose output equals its source, twice.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc answers every request from the promise that the cache holds, and each host's inputs are recorded.
 * @evidence contracts/testing.md#independent-expectations The outputs are literals of the answer, and the inputs are the declaration and the three files that the test wrote. A wrapper belongs to the host.
 * @evidence contracts/testing.md#distinguishing-cases A pending against a ready generation, a first against a repeated request, a wrapper against a module, and an output that changes nothing.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs, and a generation that the test settles stands for a compile.
 */
export async function test_cached_delivery_shares_one_owner_and_repeats_watch_handoffs(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { cache, code, key, modules, source } = fixture;
  const expected = [
    fixture.at("src/types.d.ts"),
    ...fixture.hostInputs,
  ].sort();
  const cached = fixture.observe();
  const { promise, resolve } =
    Promise.withResolvers<TtscCachedProjectTransform>();
  cache.set(key, promise);
  const deliver = async (file: string, text?: string) => {
    const inputs: string[] = [];
    const output = await fixture.deliver(
      file,
      { addWatchFile: (input) => void inputs.push(input) },
      text,
    );
    return { code: output?.code, inputs: inputs.sort() };
  };
  const ledger = new TestFailureLedger();
  try {
    for (const query of ["?raw", "?worker"])
      await ledger.rowAsync(`a wrapper by ${query}`, async () => {
        assert.deepEqual(
          await deliver(
            modules[0]! + query,
            'export default "HOST-WRAPPER";\n',
          ),
          { code: undefined, inputs: [] },
          "it waits for no generation",
        );
        assert.equal(cache.get(key), promise);
      });
    await ledger.rowAsync("requests before the generation", async () => {
      const deliveries = modules.map((file) => deliver(file));
      try {
        assert.equal(cache.size, 1);
        assert.equal(cache.get(key), promise);
      } finally {
        // The next row waits for the same generation.
        resolve(cached);
      }
      assert.deepEqual(
        await Promise.all(deliveries),
        modules.map(() => ({ code, inputs: expected })),
      );
      assert.equal(cache.get(key), promise);
    });
    await ledger.rowAsync("the same requests again", async () => {
      assert.deepEqual(
        await Promise.all(modules.map((file) => deliver(file))),
        modules.map(() => ({ code, inputs: expected })),
      );
      assert.equal(cache.get(key), promise);
    });
    await ledger.rowAsync("an output that equals its source", async () => {
      const generation = fixture.keep(
        fixture.observe({
          typescript: Object.fromEntries(
            fixture.names.map((name) => [name, source]),
          ),
        }),
      );
      for (const round of ["first", "second"]) {
        assert.deepEqual(
          await deliver(modules[0]!),
          { code: undefined, inputs: expected },
          `${round}: the host keeps its own text`,
        );
        assert.equal(cache.get(key), generation, round);
      }
    });
  } finally {
    resolve(cached);
    fixture.dispose();
  }
  ledger.throwIfFailed("the deliveries of one generation");
}
