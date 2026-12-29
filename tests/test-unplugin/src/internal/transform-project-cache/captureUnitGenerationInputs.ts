import assert from "node:assert/strict";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/resultFilesystem";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";

/**
 * Record the project and the outside inputs of a handwritten generation by the
 * captures that a compile runs, through the filesystem of its result.
 *
 * The signatures are only returned, because a generation that keeps them proves
 * an input without reading it.
 */
export function captureUnitGenerationInputs(
  cached: TtscCachedProjectTransform,
) {
  const filesystem = resultFilesystem(cached.result);
  const project = collectProjectInputSnapshot(
    cached.projectRoot,
    envelopeDerivation(cached).identityContext,
    filesystem,
    undefined,
    { policy: cached.membershipPolicy },
  );
  assert.equal(project.complete, true, "the project was read whole");
  cached.inputHashes = project.hashes;
  cached.projectDirectories = project.projectDirectories;
  cached.authority = GenerationAuthority.REUSABLE;

  const selected = selectExternalInputPaths({
    filesystem,
    membershipPolicy: cached.membershipPolicy,
    projectRoot: cached.projectRoot,
    result: cached.result,
  });
  const external = captureExternalInputSnapshot(cached, selected, undefined);
  assert.equal(external.complete, true, "each outside input was proven");
  cached.externalInputPaths = selected;
  cached.externalInputHashes = external.hashes;
  cached.externalInputObservations = external.observations;
  cached.externalInputRealpaths = external.realpaths;
  return { external, project, selected };
}
