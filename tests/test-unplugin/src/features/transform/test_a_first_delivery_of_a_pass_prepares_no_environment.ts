import assert from "node:assert/strict";

import { usesPreparedPluginBuildEnvironments } from "../../../../../packages/unplugin/src/core/transform/inputs/preparePluginBuildEnvironments";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { createPassOnlyDeliveryFixture } from "../../internal/transform-project-cache/createPassOnlyDeliveryFixture";

/**
 * Verifies the first delivery of a module in the pass of its generation does
 * not prepare the environment of the native plugins again
 * (samchon/ttsc#1712).
 *
 * The compile of this pass has just used that environment. A preparation for
 * each module asks the Go toolchain as often as a project has modules.
 *
 * 1. Prepare a first delivery in the pass of the generation.
 * 2. Prepare the same module in the next pass, which has to look again.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscGenerationProof.prepare runs on a kept generation, and the owner of the preparation tells whether it was entered.
 * @evidence contracts/testing.md#independent-expectations Only the pass differs between both calls, and only the later one has no compile of its own.
 * @evidence contracts/testing.md#distinguishing-cases The same module and generation in its own and in the next pass.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. The generation names no plugin source, so no toolchain is asked.
 */
export async function test_a_first_delivery_of_a_pass_prepares_no_environment(): Promise<void> {
  const fixture = createPassOnlyDeliveryFixture();
  try {
    const cached = fixture.generation();
    const prepared = () => usesPreparedPluginBuildEnvironments(cached.result);
    assert.equal(prepared(), false);
    await TtscGenerationProof.prepare(cached, fixture.sibling, 1);
    assert.equal(prepared(), false, "its own pass has the proof");
    await TtscGenerationProof.prepare(cached, fixture.sibling, 2);
    assert.equal(prepared(), true, "another pass needs a new one");
  } finally {
    fixture.dispose();
  }
}
