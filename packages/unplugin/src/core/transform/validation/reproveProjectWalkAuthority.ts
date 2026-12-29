import { GenerationAuthority } from "../cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscGenerationProof } from "./TtscGenerationProof";
import { provesProjectWalk } from "./provesProjectWalk";

/**
 * Restore the project tracker's authority by walking the project, when that
 * tracker alone lost it (samchon/ttsc#1964).
 *
 * A project tracker turns `unverified` when it hears an event it cannot
 * classify, such as one below a directory deleted before the event arrived.
 * Tools create and delete such directories under the project root while a dev
 * server runs. The tracker still hears everything after the gap, so one walk
 * that proves the recorded project state closes it. External inputs keep their
 * own trackers' proof, which the gap never touched; re-proving them with the
 * complete snapshot cost every delivery a read of each external input.
 *
 * Returns `undefined` when the re-proof does not apply: the project tracker is
 * healthy or failed, another tracker lost its authority too, or the generation
 * has no complete recorded walk. Returns `false` when the walk no longer
 * matches the record, and `true` after the walk matched and the flag was
 * cleared. The caller refreshes the generation's clock reference first, once
 * for this walk and the proofs that follow it.
 *
 * @evidence contracts/common.md#principled-implementation An unverified tracker still hears every later event, and the walk proves the project state it covers, so clearing the flag after a matching walk restores exactly the authority the gap withdrew. A host-input or candidate tracker that only lost its authority keeps the complete snapshot; one that failed has no proof the gap could have touched.
 * @evidence contracts/common.md#clear-and-simple-design One operation decides applicability and clears the flag; the clock belongs to the caller and the walk with its witnesses to provesProjectWalk.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed project tracker or another tracker's lost authority is left alone; the flag is cleared only after a matching walk.
 * @evidence contracts/common.md#meaningful-documentation The comment names the triggering event, the authority restored, the scope left to other trackers and the three outcomes.
 * @evidence contracts/portability.md#os-neutral-implementation The walk uses the generation's filesystem view, membership policy and identity context; no platform branch exists here.
 * @evidence contracts/performance.md#efficient-algorithms Cost is one project walk, proportional to project directories and declared project inputs; external inputs are not read.
 * @evidence contracts/performance.md#reuse-equivalent-work Proven project signatures and the current directory listing are adopted, so later deliveries reuse them while metadata and clock ordering hold.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Adoption replaces the directory snapshot and merges signatures into generation-owned records bounded by the project's input spellings; no handle is opened.
 */
export function reproveProjectWalkAuthority(
  /** Generation with a caller-refreshed clock whose trackers decide this. */
  cached: TtscCachedProjectTransform,
  proof?: TtscGenerationProof.Transaction,
): boolean | undefined {
  const project = cached.projectMutationTracker;
  const host = cached.hostInputMutationTracker;
  const candidates = cached.candidateMutationTracker;
  if (
    project === undefined ||
    project.failed ||
    project.unverified !== true ||
    lostAuthority(host) ||
    lostAuthority(candidates) ||
    cached.result.type !== "success" ||
    !GenerationAuthority.isReusable(cached) ||
    cached.projectDirectories === undefined
  )
    return undefined;
  // The gap can be newer than a walk another member of the round made, so only
  // a walk made now closes it.
  if (!provesProjectWalk(cached, proof, true)) return false;
  project.unverified = false;
  return true;
}

/**
 * Whether a tracker lost an authority only a complete snapshot restores. One
 * that failed or never opened has none to lose, so its inputs are read anyway.
 */
function lostAuthority(
  tracker: TtscCachedProjectTransform["hostInputMutationTracker"],
): boolean {
  return tracker?.failed !== true && tracker?.unverified === true;
}
