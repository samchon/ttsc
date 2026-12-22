import assert from "node:assert/strict";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import type { TtscHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/TtscHostInputValidation";
import { matchesUniversalHostInputTrees } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputTrees";
import { createMovingEnvironmentUnitFixture } from "../../internal/transform-project-cache/createMovingEnvironmentUnitFixture";

/**
 * Verifies successful tree revalidation records its starting environment,
 * forcing a later silent validation to reprove a move arriving during proof.
 *
 * The recorded state belongs to the moved environment, but the proof starts
 * before the move, which the first source metadata read causes. A successful
 * comparison cannot retroactively certify the post-proof label.
 *
 * 1. Supply an environment that moves during the proof and record the moved state.
 * 2. Validate through the environment move and require true with before label.
 * 3. Reset only read counts and require another true with actual source reads.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual matchesUniversalHostInputTrees twice over an existing manifest. First success must record before; second success must perform source metadata reads instead of treating the move during the first proof as already certified.
 * @evidence contracts/testing.md#independent-expectations The supplied labels and the read that moves them fix the event order independently of the validator. The expected older label and nonzero second reads follow that order, not a product-generated snapshot.
 * @evidence contracts/testing.md#distinguishing-cases First successful proof contrasts with forbidden moved labeling, then quiet tracker plus later current environment requires reproof. The capture sibling owns fresh-manifest admission. Resetting the read count never moves the environment back.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored files, a supplied build environment and authored manifest and tracker fields. No process runs.
 */
export function test_tree_validation_records_the_environment_its_proof_started_from(): void {
  const fixture = createMovingEnvironmentUnitFixture();
  const result = { type: "success", typescript: {} };
  TRANSFORM_RESULT_FILESYSTEM.set(result as never, fixture.filesystem);
  const tracker: TtscProjectMutationTracker = {
    changes: new Set(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set([fixture.source]),
    failed: false,
    membershipChanged: false,
  };
  const cached = {
    hostInputMutationTracker: tracker,
    result,
  } as unknown as TtscCachedProjectTransform;
  const validation: TtscHostInputValidation = {
    covered: new Set([fixture.source]),
    entries: new Map(),
    missing: new Map(),
    trees: new Map([[fixture.source, fixture.movedState]]),
  };

  assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
  assert.equal(
    validation.treeEnvironments?.get(fixture.source),
    "before",
    "the recorded environment is one the proof did not start from",
  );

  fixture.resetReads();
  assert.equal(matchesUniversalHostInputTrees(cached, validation), true);
  assert.ok(
    fixture.reads() > 0,
    "a silent tree was skipped under an environment it was not proven under",
  );
}
