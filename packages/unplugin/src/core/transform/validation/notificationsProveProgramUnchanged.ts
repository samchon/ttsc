import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import { refreshFilesystemClockReference } from "../clock/refreshFilesystemClockReference";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { isProjectWalkPath } from "../project/isProjectWalkPath";
import { notificationsProveMembership } from "../tracker/notificationsProveMembership";
import type { TtscGenerationProof } from "./TtscGenerationProof";
import { TtscInputLocations } from "./TtscInputLocations";
import { matchesProvenInput } from "./matchesProvenInput";
import { matchesUniversalHostInputs } from "./matchesUniversalHostInputs";
import { reproveProjectWalkAuthority } from "./reproveProjectWalkAuthority";
import {
  silentTrackerCoverage,
  uncoveredWatchInputs,
} from "./uncoveredWatchInputs";

/**
 * Whether the generation's live notifications prove its program could not have
 * changed since capture (samchon/ttsc#1398).
 *
 * A module outside the program stays outside it until the program changes: a
 * config admits it, or an input starts importing it. Either one is an event the
 * generation's watchers report, a membership change, a content change of a
 * program input, or a changed universal input. While none has been reported and
 * every watcher can vouch for content, the out-of-program answer holds, and the
 * delivery skips the project walk it used to pay every time. A project tracker
 * that alone lost its authority is re-proven by one walk first
 * (samchon/ttsc#1964).
 *
 * Silence stands only for the inputs a quiet watcher covers by name. Every
 * other input of the program, such as a symbolic link, a hard-linked file or
 * one below a watch not proven to deliver, is proven by its own recorded state
 * (samchon/ttsc#2169). A heard event outside the walk or a watch not proven to
 * deliver withdraws only the inputs it overlaps, so one such event does not
 * send every input back to its own proof. A generation without a graph cannot
 * enumerate its program, so it is never proven here.
 *
 * @evidence contracts/common.md#principled-implementation Proven membership and healthy complete content notifications exclude program-input changes; universal validation separately qualifies configuration and plugin-source authority.
 * @evidence contracts/common.md#clear-and-simple-design One admission predicate composes membership, relevant tracker changes and universal proof for out-of-program deliveries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed or omitted notification streams cannot prove unchanged state; unrelated project events are excluded only by compiler membership policy.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain out-of-program stability and relevant change categories before tags.
 * @evidence contracts/portability.md#os-neutral-implementation Actual watcher content authority, compiler membership policy and same-device clock references qualify native observations without OS-name-derived case rules.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Trackers and clock references belong to the generation owner; this predicate retains no history or resource.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A project tracker that alone lost authority first costs one project walk.
 *   Scans the three trackers' recorded changes until a relevant event. Each
 *   project event pays lexical policy checks and native lstat along its path;
 *   costs follow event count, path components and policy matching. Admission
 *   then refreshes the native clock probe and validates universal coverage,
 *   unresolved content/candidates and plugin environment/tree authority. A
 *   quiet stream does not make that delegated work constant or eliminate it.
 *   Inputs outside silent coverage are found once per coverage state and each
 *   pays its own metadata or content proof.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Qualified current notification and universal authority permit sibling
 *   out-of-program deliveries to reuse the generation without another project
 *   walk. The predicate is recomputed against live flags and recorded events;
 *   it caches no boolean permission across a tracker or universal change.
 */
export function notificationsProveProgramUnchanged(
  /**
   * Generation supplying live tracker state, compiler policy and universal
   * proof.
   */
  cached: TtscCachedProjectTransform,
  proof?: TtscGenerationProof.Transaction,
): boolean {
  // The project walk and the universal inputs no tracker vouches for are proven
  // by metadata, which stands for content only against a reference minted since
  // any rollback, as every other delivery proof mints before it reads.
  refreshFilesystemClockReference(
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.get(cached),
    resultFilesystem(cached.result),
    cached.projectRoot,
  );
  if (reproveProjectWalkAuthority(cached, proof) === false) return false;
  if (!notificationsProveMembership(cached)) return false;
  for (const tracker of [
    cached.projectMutationTracker,
    cached.hostInputMutationTracker,
    cached.candidateMutationTracker,
  ]) {
    if (tracker === undefined) continue;
    if (
      tracker.contentAuthoritative !== true ||
      tracker.membershipChanged ||
      tracker.changesOmitted
    ) {
      return false;
    }
    for (const changed of tracker.changes) {
      // The project observer also hears paths the walk never enters, such as
      // a package directory named like a source; only what the walk covers
      // can be a program input. Every other tracker's paths are inputs.
      if (
        tracker !== cached.projectMutationTracker ||
        isProjectWalkPath(
          cached.projectRoot,
          changed,
          undefined,
          resultFilesystem(cached.result),
          cached.membershipPolicy,
        )
      ) {
        return false;
      }
    }
  }
  if (
    cached.projectMutationTracker === undefined ||
    cached.hostInputValidation === undefined
  ) {
    return false;
  }
  const hostValidation = cached.hostInputValidation;
  if (!matchesUniversalHostInputs(cached, hostValidation, proof)) return false;
  // Silence speaks only for the inputs a watcher covers by name. A symbolic
  // link or a hard-linked source changes through another name, and an input
  // below an unproven watch may change unheard, so capture left each out of
  // coverage and each is proven by its own recorded state here. Without a
  // graph the program's inputs are not enumerated, so nothing can stand in
  // for the walk.
  if (cached.result.type === "exception" || cached.result.graph === undefined)
    return false;
  const state = envelopeDerivation(cached);
  const locations =
    proof?.frontier?.locations ?? new TtscInputLocations(cached);
  for (const input of uncoveredWatchInputs(
    cached,
    hostValidation,
    {
      project: silentTrackerCoverage(cached.projectMutationTracker),
      host: silentTrackerCoverage(cached.hostInputMutationTracker),
      candidate: silentTrackerCoverage(cached.candidateMutationTracker),
    },
    false,
  ))
    if (!matchesProvenInput(cached, state, input, proof?.frontier, locations))
      return false;
  return true;
}
