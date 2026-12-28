import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { matchesCachedExternalInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedExternalInputs";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies the comparison of external inputs ends at the first one that
 * changed.
 *
 * A generation with one changed input is compiled again, whatever the others
 * hold. Reading the rest of a large dependency set only delays that compile.
 *
 * 1. Cache a generation with five external inputs whose digests are stale.
 * 2. Compare them through operations that record each path they touch.
 * 3. Assert only the first was touched, and that its metadata was read once.
 *
 * @evidence contracts/testing.md#behavioral-verification matchesCachedExternalInputs runs over real files through counting operations.
 * @evidence contracts/testing.md#independent-expectations One mismatch decides the answer, so nothing after it can be needed, neither another file nor a second look at the same one.
 * @evidence contracts/testing.md#distinguishing-cases All five digests are stale, so a comparison that goes on touches four more paths.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler starts.
 */
export function test_first_changed_external_input_ends_the_comparison(): void {
  const fixture = createCachedDeliveryUnitFixture();
  try {
    const projectRoot = path.dirname(path.dirname(fixture.file));
    const depDir = path.join(projectRoot, "node_modules", "short-circuit");
    fs.mkdirSync(depDir, { recursive: true });
    const deps = Array.from({ length: 5 }, (_, index) => {
      const file = path.join(depDir, `dep${index}.d.ts`);
      fs.writeFileSync(file, `export declare const d${index}: number;\n`);
      return file;
    });
    const touched = new Set<string>();
    let dep0Lstats = 0;
    const filesystem = transformFilesystem(
      createTtscTransformCache({
        readFile(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.readFileSync(file);
        },
        lstat(file) {
          if (deps.includes(file)) touched.add(file);
          if (file === deps[0]) dep0Lstats += 1;
          return fs.lstatSync(file, { bigint: true });
        },
        stat(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.statSync(file);
        },
        statBigInt(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.statSync(file, { bigint: true });
        },
      }),
    );
    const result = { ...fixture.good.result };
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const cached = observeValidationUnitGeneration(projectRoot, result);
    cached.externalInputPaths = [...deps];
    cached.externalInputHashes = Object.fromEntries(
      deps.map((file) => [file, "stale-digest"]),
    );
    const outcome = matchesCachedExternalInputs(cached);
    assert.deepEqual(outcome, { matches: false, signatures: {} });
    assert.deepEqual(
      [...touched],
      [deps[0]!],
      "first mismatch must stop without probing trailing external inputs",
    );
    assert.equal(
      dep0Lstats,
      1,
      "mismatched input must return before recapturing post-read metadata signature",
    );
  } finally {
    fixture.dispose();
  }
}
