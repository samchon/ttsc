import assert from "node:assert/strict";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { matchesUniversalHostInputTrees } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputTrees";
import { TestProject } from "../../../../utils/src/TestProject";
import { createMovingEnvironmentUnitFixture } from "../../internal/transform-project-cache/createMovingEnvironmentUnitFixture";

/**
 * Verifies tree capture records the environment its proof started under, so a
 * move during proof requires a later silent delivery to reprove the tree.
 *
 * The first source metadata read moves the supplied environment. The result
 * holds the source's state under the moved one, so the proof succeeds.
 *
 * 1. Supply an environment that moves during the proof and a moved-state envelope.
 * 2. Capture through the first-read environment move and require successful tree
 *    admission with the label from before the move.
 * 3. Reset only metadata-read counts and require a later successful validation to
 *    read again despite identical silent source coverage.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls actual captureUniversalHostInputValidation then matchesUniversalHostInputTrees. Capture must succeed and record before, not moved; subsequent validation must succeed with a positive source metadata-read count rather than silently skipping.
 * @evidence contracts/testing.md#independent-expectations A proof cannot certify an environment arriving after its start. The supplied labels and the read that moves them establish the order; a count greater than zero observes actual reproof, without requiring a product-derived exact scan count.
 * @evidence contracts/testing.md#distinguishing-cases Successful admission contrasts with the forbidden post-move label; next-delivery positive reads distinguish reproof from a stale quiet skip. The sibling validation entry owns the same movement during existing-manifest proof.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored files and a supplied build environment. Authored envelope/tracker fields are capture arguments, not evidence that a compiler produced them. No process runs.
 */
export function test_tree_capture_records_the_environment_its_proof_started_from(): void {
  const fixture = createMovingEnvironmentUnitFixture();
  const result = {
    type: "success",
    typescript: {},
    pluginSources: { [fixture.source]: fixture.movedState },
  };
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
    projectRoot: fixture.project,
    result,
    scratchDirectory: TestProject.tmpdir("ttsc-unplugin-moving-scratch-"),
    temporaryTsconfig: undefined,
  } as unknown as TtscCachedProjectTransform;

  const { validation } = captureUniversalHostInputValidation(
    cached,
    path.join(fixture.project, "src", "index.ts"),
    {},
  );
  assert.ok(validation, "the capture refused a tree that holds");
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
