import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { selectWatchInputs } from "../envelope/selectWatchInputs";
import { notificationsProveMembership } from "../tracker/notificationsProveMembership";
import { reportsMembershipChange } from "../tracker/reportsMembershipChange";
import type { TtscGenerationProof } from "./TtscGenerationProof";
import { TtscInputLocations } from "./TtscInputLocations";
import { matchesProvenInput } from "./matchesProvenInput";
import { matchesUniversalHostInputs } from "./matchesUniversalHostInputs";
import { provesProjectWalk } from "./provesProjectWalk";
import { reproveProjectWalkAuthority } from "./reproveProjectWalkAuthority";
import {
  silentTrackerCoverage,
  uncoveredWatchInputs,
} from "./uncoveredWatchInputs";

/**
 * Validate one graph-bearing cached output against only the inputs that can
 * affect that file. The delivery validator establishes its complete baseline
 * before admitting this path. Here live project notifications qualify current
 * membership, and universal and derived inputs still require their own proof.
 *
 * Returns `undefined` when this narrow proof is unavailable — live
 * notifications can no longer prove membership, or the generation carries no
 * universal-input manifest. That is the absence of a proof, not evidence of a
 * change, so the caller falls back to complete-snapshot validation instead of
 * discarding the generation. A reported membership event, a changed universal
 * input, or a changed derived input is evidence, and returns `false`.
 *
 * A project tracker that alone lost its authority is re-proven by a project
 * walk first (`reproveProjectWalkAuthority`), so external inputs keep their
 * notification proof (samchon/ttsc#1964).
 *
 * A delivery without trusted notifications stays narrow: a project walk proves
 * membership, and the module's own inputs are proven by metadata
 * (samchon/ttsc#1971). The complete snapshot instead proved every input of the
 * program, which the delivered module does not depend on.
 *
 * @evidence contracts/common.md#principled-implementation Proven membership and a universal manifest qualify derived-input validation; undefined distinguishes unavailable narrow authority from an observed mismatch.
 * @evidence contracts/common.md#clear-and-simple-design One narrow boundary composes universal and per-input proofs while its caller owns complete-snapshot fallback.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost watcher authority cannot be converted to false unchanged data or an invented dependency set.
 * @evidence contracts/common.md#meaningful-documentation Separate native paragraphs distinguish baseline admission, current membership authority and the three-state verdict's required caller behavior.
 * @evidence contracts/portability.md#os-neutral-implementation Native lexical spelling qualifies exact manifest coverage while dependency selection and its validators use the generation's filesystem identity policy.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This boundary borrows generation trackers and manifests; their owners acquire and retire retained resources.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Fixed membership flag checks precede universal validation and one selected
 *   input scan. A project tracker that alone lost authority, or trackers
 *   that prove nothing, add one project walk per round over project directories
 *   and declared project inputs. Universal costs include coverage/event comparisons, unresolved
 *   native probes/content and mandatory tree/environment qualification. A first
 *   module spelling also derives its graph/dependency union; each unskipped
 *   input pays native identity/metadata and any necessary predicate/content
 *   replay. Work follows these populations, path text and bytes, not just the
 *   number of modules or a fixed membership check.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Immutable envelope selections, universal manifests and currently qualified
 *   per-input signatures serve sibling deliveries. Universal validation is
 *   invoked on each call. The silent coverage of authoritative scopes lets
 *   sibling deliveries share the exact coverage decision, and a heard event
 *   withdraws only the inputs it overlaps. A candidate watcher only proves a
 *   recorded file-unavailability predicate. The native gate has already
 *   replayed direct external inputs. Other unproven inputs need the module's
 *   own selection. Members of one watcher drain round skip inputs another
 *   member proved after the round ended, and all of them once a member proved
 *   the complete snapshot (samchon/ttsc#1967).
 */
export function matchesNarrowPersistentInputs(
  /**
   * Generation whose baseline, trackers and input witnesses the caller
   * qualified.
   */
  cached: TtscCachedProjectTransform,
  /** Delivered file spelling selecting this envelope's dependency closure. */
  file: string,
  proof?: TtscGenerationProof.Transaction,
): boolean | undefined {
  if (reportsMembershipChange(cached)) {
    return false;
  }
  if (reproveProjectWalkAuthority(cached, proof) === false) return false;
  if (!notificationsProveMembership(cached)) {
    // A tracker that still hears regains its authority from one complete
    // snapshot, so the deliveries after it are quiet again.
    if (
      [
        cached.projectMutationTracker,
        cached.hostInputMutationTracker,
        cached.candidateMutationTracker,
      ].some(
        (tracker) =>
          tracker !== undefined && !tracker.failed && tracker.unverified,
      )
    )
      return undefined;
    // One that failed or never opened regains nothing. The walk proves
    // membership in its place, and the module's own inputs are proven by
    // metadata below (samchon/ttsc#1971).
    if (!provesProjectWalk(cached, proof)) return false;
  }
  const state = envelopeDerivation(cached);
  const hostValidation = cached.hostInputValidation;
  if (hostValidation === undefined) {
    return undefined;
  }
  if (!matchesUniversalHostInputs(cached, hostValidation, proof)) {
    return false;
  }
  // A complete snapshot another member of this round read covers every input
  // the narrow selection could name.
  if (proof?.frontier?.snapshot === true) return true;
  const verified =
    proof?.cached === cached &&
    proof.groupedWatchInputs === true &&
    proof.locations !== undefined;
  const coverage = verified
    ? {
        project: silentTrackerCoverage(cached.projectMutationTracker),
        host: silentTrackerCoverage(cached.hostInputMutationTracker),
        candidate: silentTrackerCoverage(cached.candidateMutationTracker),
      }
    : undefined;
  if (
    coverage !== undefined &&
    (coverage.project !== undefined ||
      coverage.host !== undefined ||
      coverage.candidate !== undefined) &&
    uncoveredWatchInputs(cached, hostValidation, coverage, true).length === 0
  )
    return true;
  const inputs = selectWatchInputs({
    file,
    projectRoot: cached.projectRoot,
    result: cached.result,
    scratchDirectory: cached.scratchDirectory,
    temporaryTsconfig: cached.temporaryTsconfig,
  });
  const locations =
    proof?.frontier?.locations ?? new TtscInputLocations(cached);
  for (const input of inputs) {
    // Skip by spelling, not identity: the manifest proved this exact path, and
    // an alias of the same physical file is a different input whose own
    // retarget nothing else would see.
    if (hostValidation.covered.has(path.resolve(input))) {
      continue;
    }
    if (!matchesProvenInput(cached, state, input, proof?.frontier, locations)) {
      return false;
    }
  }
  return true;
}
