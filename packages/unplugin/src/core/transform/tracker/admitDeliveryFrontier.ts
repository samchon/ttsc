import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscDeliveryFrontier } from "./TtscDeliveryFrontier";

/**
 * Tell the generation's trackers whether the delivery about to be validated
 * drained them. Validation is synchronous, so no other delivery can change the
 * answer before it ends (samchon/ttsc#1968).
 *
 * @evidence contracts/common.md#principled-implementation Silence is proof only after a drain, so a delivery that skipped it marks every tracker before its validators ask.
 * @evidence contracts/common.md#clear-and-simple-design One assignment per tracker replaces a flag threaded through every validator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recorded changes and failures are left as they are; only silence loses its meaning.
 * @evidence contracts/common.md#meaningful-documentation The comment states the synchronous scope the assignment relies on.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation No native boundary is involved.
 * @evidence contracts/performance.md#efficient-algorithms Three constant assignments.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work There is no computation to reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained beyond the trackers' own flag.
 */
export function admitDeliveryFrontier(
  cached: TtscCachedProjectTransform,
  frontier: TtscDeliveryFrontier,
): void {
  for (const tracker of [
    cached.projectMutationTracker,
    cached.hostInputMutationTracker,
    cached.candidateMutationTracker,
  ])
    if (tracker !== undefined) tracker.undrained = !frontier.drained;
}
