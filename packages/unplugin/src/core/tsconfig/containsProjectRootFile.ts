import { insideExcludedProjectDirectory } from "../transform/project/insideExcludedProjectDirectory";
import type { ITtscProjectMembershipPolicy } from "./ITtscProjectMembershipPolicy";
import { matchesProjectExcludeGlob } from "./matchesProjectExcludeGlob";
import { matchesProjectRootFile } from "./matchesProjectRootFile";
import { policyUsesCaseSensitiveFileNames } from "./policyUsesCaseSensitiveFileNames";

/**
 * Whether a project's program takes `file` as a root file.
 *
 * TypeScript applies `exclude` to what `include` matched and takes each `files`
 * entry as it is. A project therefore does not contain a file that its
 * `exclude` names, by a directory or by a wildcard, unless `files` lists it.
 *
 * A file that another source imports is no root file, so `false` does not say
 * that the program lacks it.
 *
 * @param platform The grammar of the paths, which a foreign filesystem view
 *   states for itself.
 * @evidence contracts/common.md#principled-implementation
 *   The answer joins the three parts of the compiler's own root selection, and
 *   `files` stands above `exclude` as it does there.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Each part keeps its own owner; this function alone decides how they join.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No folder name is known here. A policy whose config could not be read
 *   admits every file, as its root match does.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose states the precedence and what a negative answer leaves open.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   One platform selects the path grammar of all three parts, and the policy's
 *   compiler answer selects their comparison.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A file that no spec matches costs one root match. Only an excluded file of
 *   a project with `files` entries costs a second one, whose patterns are
 *   compiled for the call.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The parts keep their compiled patterns by policy. The match of `files`
 *   alone builds a policy of its own and shares nothing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Nothing outlives the call; the parts hold their patterns weakly.
 */
export function containsProjectRootFile(
  file: string,
  policy: ITtscProjectMembershipPolicy,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!matchesProjectRootFile(file, policy, false, platform)) return false;
  if (
    !insideExcludedProjectDirectory(file, policy, false, platform) &&
    !matchesProjectExcludeGlob(file, policy, platform)
  )
    return true;
  const specs = policy.rootFileSpecs;
  return (
    specs !== undefined &&
    specs.files.length !== 0 &&
    matchesProjectRootFile(
      file,
      {
        ...policy,
        rootFileSpecs: { ...specs, include: [] },
        useCaseSensitiveFileNames: policyUsesCaseSensitiveFileNames(policy),
      },
      false,
      platform,
    )
  );
}
