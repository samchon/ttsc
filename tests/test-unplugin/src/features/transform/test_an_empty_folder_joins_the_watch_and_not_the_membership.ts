import assert from "node:assert/strict";
import fs from "node:fs";

import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies a folder that appears without a source is handed to the host for its
 * watch, while the generation and the digest of its files stay.
 *
 * The next source can appear in that folder. A host that does not watch it
 * misses that source, and a digest that counted it would compile for nothing.
 *
 * 1. Deliver a module to a host that asks for the membership of the project.
 * 2. Add an empty folder, open the next pass, and deliver the module again.
 * 3. Deliver it to a host that does not ask.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc hands over the inputs of a kept generation in two passes, and their membership evidence is compared.
 * @evidence contracts/testing.md#independent-expectations An empty folder holds no source, so the digest has no reason to move, and the list of folders has one more.
 * @evidence contracts/testing.md#distinguishing-cases The evidence before and after the folder, the evidence that was already handed over, and a host that asks against one that does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler and no native watch run.
 */
export async function test_an_empty_folder_joins_the_watch_and_not_the_membership(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const generation = fixture.keep(fixture.observe());
  const deliver = async (membership: boolean) => {
    let inputs: readonly TtscWatchInput[] = [];
    const output = await fixture.deliver(fixture.modules[0]!, {
      addWatchFiles: (batch) => {
        inputs = batch;
      },
      membership,
    });
    assert.equal(output?.code, fixture.code);
    assert.equal(fixture.cache.get(fixture.key), generation);
    return inputs.flatMap(({ evidence, file }) =>
      evidence?.state?.codec === "membership"
        ? [{ file, state: evidence.state }]
        : [],
    );
  };
  try {
    beginTtscTransformBuild(fixture.cache);
    const [before, ...others] = await deliver(true);
    assert.ok(before);
    assert.deepEqual(others, []);
    assert.equal(before.file, fixture.root);
    assert.ok(before.state.directories.includes(fixture.at("src")));

    const added = fixture.at("src/added");
    fs.mkdirSync(added);
    beginTtscTransformBuild(fixture.cache);
    const [after, ...more] = await deliver(true);
    assert.ok(after);
    assert.deepEqual(more, []);
    assert.equal(after.state.digest, before.state.digest, "no source came");
    assert.ok(after.state.directories.includes(added), "one can come here");
    assert.equal(
      before.state.directories.includes(added),
      false,
      "the evidence of the first delivery is left as it was",
    );
    assert.deepEqual(await deliver(false), []);
  } finally {
    fixture.dispose();
  }
}
