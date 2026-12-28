import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies the first delivery of each module in a pass shares the proof of the
 * first one, and that a module asked for twice is proven again.
 *
 * The modules of one build have to come from one compile. A second request for
 * the same module means that the host starts over, so it needs the present
 * files.
 *
 * 1. Open a pass, deliver one module, and edit the plugin.
 * 2. Deliver every other module of the project.
 * 3. Ask for the first module a second time.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc serves the pass, and the choice of the cache answers for the repeated module.
 * @evidence contracts/testing.md#independent-expectations The edit comes after the first delivery, so the proof of the pass is older than it, and a new look at the plugin has to refuse the generation.
 * @evidence contracts/testing.md#distinguishing-cases Five first deliveries after the edit against one repeated one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs, so it ends at the choice of a new compile.
 */
export async function test_a_pass_proves_its_generation_once_for_every_first_delivery(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { cache, code, key } = fixture;
  const cached = fixture.observe();
  const generation = fixture.keep(cached);
  const [first, ...others] = fixture.modules as [string, ...string[]];
  const ledger = new TestFailureLedger();
  try {
    beginTtscTransformBuild(cache);
    assert.equal((await fixture.deliver(first))?.code, code);
    assert.equal(typeof cached.deliveryEpoch, "number");
    assert.equal(cache.get(key), generation);
    fs.appendFileSync(
      fixture.at("plugin.cjs"),
      "// edited after the first delivery\n",
    );
    for (const file of others)
      await ledger.rowAsync(path.basename(file), async () => {
        assert.equal((await fixture.deliver(file))?.code, code);
        assert.equal(cache.get(key), generation, "one compile for the pass");
      });
    ledger.row("the first module again", () => {
      assert.equal(
        fixture.action(cached, generation, first, cached.deliveryEpoch),
        "capture",
      );
      assert.equal(cache.has(key), false, "the generation is given up");
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the deliveries of one pass");
}
