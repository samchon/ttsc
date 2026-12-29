import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { captureUnitGenerationInputs } from "../../internal/transform-project-cache/captureUnitGenerationInputs";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies a folder that bears the name of a config is a proven input of a
 * generation, and ends it when a file takes its place.
 *
 * A plugin that looks for its config passes over such a folder. A folder has no
 * content to hash, and a proof that calls it unreadable would compile on each
 * delivery.
 *
 * 1. Record the folder as an input of the host, and capture it.
 * 2. Deliver a module three times.
 * 3. Put a config file in the place of the folder.
 *
 * @evidence contracts/testing.md#behavioral-verification Both captures, transformTtsc and the choice of the cache run over a real folder and then a real file.
 * @evidence contracts/testing.md#independent-expectations The hash of a folder is the SHA-256 of the marker that the protocol documents, and Node tells its address.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged folder in three deliveries against a file of the same name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs, so it ends at the choice of a new compile.
 */
export async function test_a_folder_named_as_a_config_is_proven_until_it_is_a_file(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { cache, key } = fixture;
  const module = fixture.modules[0]!;
  const candidate = fixture.at("node_modules/nearer-config.json");
  fs.mkdirSync(candidate, { recursive: true });
  const address = fs.realpathSync.native(candidate);
  const digest = createHash("sha256")
    .update("ttsc:host-input:directory\0")
    .digest("hex");
  const cached: TtscCachedProjectTransform = {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: fixture.good.membershipPolicy,
    projectRoot: fixture.root,
    result: fixture.answer({
      dependencies: {},
      hostInputs: [candidate],
      hostInputHashes: { [candidate]: digest },
      hostInputRealpaths: { [candidate]: address },
    }),
    tsconfig: fixture.good.tsconfig,
  };
  TRANSFORM_RESULT_FILESYSTEM.set(cached.result, transformFilesystem(cache));
  const ledger = new TestFailureLedger();
  try {
    const { external, selected } = captureUnitGenerationInputs(cached);
    cached.externalInputSignatures = external.signatures;
    assert.deepEqual(selected, [candidate]);
    assert.deepEqual(Object.values(external.hashes), [digest]);
    const { validation } = captureUniversalHostInputValidation(
      cached,
      module,
      {},
    );
    assert.ok(validation);
    const entry = validation.entries.get(candidate);
    assert.equal(entry?.readable, true);
    assert.equal(entry?.realpath, address);
    cached.hostInputValidation = validation;

    const generation = fixture.keep(cached);
    for (const round of ["first", "second", "third"])
      await ledger.rowAsync(`the ${round} delivery`, async () => {
        assert.equal((await fixture.deliver(module))?.code, fixture.code);
        assert.equal(cache.get(key), generation);
      });
    ledger.row("a file in its place", () => {
      fs.rmdirSync(candidate);
      fs.writeFileSync(candidate, '{"nearer":true}\n');
      assert.equal(fixture.action(cached, generation, module), "capture");
      assert.equal(cache.has(key), false, "the generation is given up");
    });
  } finally {
    TRANSFORM_RESULT_FILESYSTEM.delete(cached.result);
    fixture.dispose();
  }
  ledger.throwIfFailed("a folder that bears the name of a config");
}
