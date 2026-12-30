import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { captureUnitGenerationInputs } from "../../internal/transform-project-cache/captureUnitGenerationInputs";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies each delivery looks for the names that a module resolution missed
 * when no watch could be opened for them.
 *
 * A file that appears under such a name changes the program. Without a watch
 * nobody tells, and a delivery that trusted the silence would keep an output of
 * the program before.
 *
 * 1. Refuse the watch of three absent names, and deliver four modules.
 * 2. Create one of the files, and ask for the next delivery.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc and the choice of the cache run over real files through a view that refuses each watch and counts looks and reads.
 * @evidence contracts/testing.md#independent-expectations The compiler asked for the existence of the names alone, so each delivery owes a look and no read. A file that appears contradicts the recorded answer.
 * @evidence contracts/testing.md#distinguishing-cases Four modules over unchanged names against one that appeared in a folder that was made anew.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler and no native watch run, so it ends at the choice of a new compile.
 */
export async function test_an_absent_candidate_is_replayed_without_a_watch(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { code, key, modules, names, root, source } = fixture;
  const missing = [0, 1, 2].map(
    (index) => `node_modules/candidate-${index}/index.ts`,
  );
  const candidates = missing.map(fixture.at);
  // A name of its own answers the folder's case policy without a process.
  for (const candidate of candidates)
    TestProject.writeFiles(path.dirname(candidate), { "kept.txt": "" });

  const counts = { probes: 0, reads: 0, watches: 0 };
  const cache = createTtscTransformCache({
    // An absence is proven by one lstat (samchon/ttsc#1966), and any other
    // observation by its stat. Both are looks.
    lstat: (file) => {
      if (candidates.includes(file)) counts.probes++;
      return fs.lstatSync(file, { bigint: true });
    },
    stat: (file) => {
      if (candidates.includes(file)) counts.probes++;
      return fs.statSync(file);
    },
    readFile: (file) => {
      if (candidates.includes(file)) counts.reads++;
      return fs.readFileSync(file);
    },
    watch: () => {
      counts.watches++;
      throw Object.assign(new Error("no watch is left"), { code: "ENOSPC" });
    },
  });
  const filesystem = transformFilesystem(cache);
  const { membershipPolicy, tsconfig } = fixture.good;
  const cached: TtscCachedProjectTransform = {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy,
    projectRoot: root,
    result: fixture.answer({
      graph: {
        candidates: Object.fromEntries(names.map((name) => [name, missing])),
        configs: [],
        edges: Object.fromEntries(names.map((name) => [name, []])),
        globals: [],
        inputObservations: Object.fromEntries(
          missing.map((name) => [name, { fileExists: false }]),
        ),
      },
    }),
    tsconfig,
  };
  TRANSFORM_RESULT_FILESYSTEM.set(cached.result, filesystem);
  const ledger = new TestFailureLedger();
  try {
    const { selected } = captureUnitGenerationInputs(cached);
    assert.deepEqual(
      candidates.filter((file) => !selected.includes(file)),
      [],
      "each missed name is an input",
    );
    const { validation } = captureUniversalHostInputValidation(
      cached,
      modules[0]!,
      {},
    );
    assert.ok(validation);
    cached.hostInputValidation = validation;
    cached.candidateMutationTracker = await createHostInputMutationTracker(
      candidates,
      filesystem,
      new Set(candidates),
      "rename",
      root,
    );
    assert.equal(cached.candidateMutationTracker.failed, true);
    assert.ok(counts.watches > 0, "a watch was asked for");

    const generation = Promise.resolve(cached);
    cache.set(key, generation);
    for (const file of modules.slice(0, 4))
      await ledger.rowAsync(path.basename(file), async () => {
        counts.probes = 0;
        counts.reads = 0;
        const output = await fixture.api.transformTtsc(
          file,
          source,
          fixture.options,
          undefined,
          cache,
        );
        assert.equal(output?.code, code);
        assert.equal(cache.get(key), generation);
        assert.ok(counts.probes > 0, "this delivery looks for itself");
        assert.equal(counts.reads, 0, "an existence needs no content");
      });
    ledger.row("a name that appeared", () => {
      const folder = path.dirname(candidates[0]!);
      fs.rmSync(folder, { recursive: true });
      TestProject.writeFiles(folder, { "index.ts": "export {};\n" });
      assert.equal(
        selectCachedGenerationAction({
          cache,
          cached,
          environment: {},
          epoch: undefined,
          file: modules[0]!,
          generation,
          key,
          source,
        }),
        "capture",
      );
      assert.equal(cache.has(key), false, "the generation is given up");
    });
  } finally {
    resetTtscTransformCache(cache);
    TRANSFORM_RESULT_FILESYSTEM.delete(cached.result);
    fixture.dispose();
  }
  ledger.throwIfFailed("deliveries over names without a watch");
}
