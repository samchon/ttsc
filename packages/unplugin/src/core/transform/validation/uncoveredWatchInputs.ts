import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscProjectMutationTracker } from "../tracker/TtscProjectMutationTracker";
import { generationWatchInputs } from "../watch/generationWatchInputs";
import type { TtscHostInputValidation } from "./TtscHostInputValidation";

/**
 * One generation's uncovered inputs, kept for the coverage they were read
 * under.
 */
interface UncoveredWatchInputs {
  readonly coverage: TtscQuietWatchCoverage;
  readonly direct: boolean;
  readonly inputs: readonly string[];
}

const UNCOVERED_WATCH_INPUTS = new WeakMap<
  TtscCachedProjectTransform,
  UncoveredWatchInputs[]
>();

/**
 * Each tracker's exact coverage, present only while its silence is proof.
 *
 * @evidence contracts/common.md#principled-implementation Each member is a tracker's own covered set as {@link quietTrackerCoverage} returned it.
 * @evidence contracts/common.md#clear-and-simple-design One record names the three trackers whose coverage a proof consults.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent member covers nothing; it never means every input.
 * @evidence contracts/common.md#meaningful-documentation The summary states when a member is present.
 * @evidence contracts/portability.md#os-neutral-implementation Members hold spellings exactly as capture recorded them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   A data shape with no behavior.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   A data shape; the sets are shared by reference with their trackers.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It owns no set; each stays owned by its tracker.
 */
export interface TtscQuietWatchCoverage {
  readonly project?: ReadonlySet<string>;
  readonly host?: ReadonlySet<string>;
  readonly candidate?: ReadonlySet<string>;
}

/**
 * The spellings one tracker's silence can stand for, or `undefined` while that
 * silence is not proof: the tracker failed, lost or omitted an event, heard a
 * change or a membership event, or watches a directory it could not prove
 * delivers (samchon/ttsc#1453).
 *
 * @evidence contracts/common.md#principled-implementation Health, verified delivery, quiet change sets and exact covered spellings are all required before a tracker's coverage is returned.
 * @evidence contracts/common.md#clear-and-simple-design One predicate defines quiet coverage for every validator that lets tracker silence stand for named inputs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A quiet but failed, unverified or partly undelivered tracker returns no coverage instead of being promoted to proof.
 * @evidence contracts/common.md#meaningful-documentation The prose lists every condition that withdraws coverage and why an unproven watch does.
 * @evidence contracts/portability.md#os-neutral-implementation It reads tracker flags and sets only; native path identity stays with the tracker.
 * @evidence contracts/performance.md#efficient-algorithms Constant flag and size checks; no input is enumerated here.
 * @evidence contracts/performance.md#reuse-equivalent-work The tracker's own covered set is returned by identity, so callers can key derived work on it.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Retains nothing; the returned set stays owned by the tracker.
 */
export function quietTrackerCoverage(
  tracker: TtscProjectMutationTracker | undefined,
): ReadonlySet<string> | undefined {
  return tracker?.contentAuthoritative === true &&
    !tracker.failed &&
    !tracker.unverified &&
    !tracker.changesOmitted &&
    !tracker.membershipChanged &&
    tracker.changes.size === 0 &&
    (tracker.unproven?.size ?? 0) === 0
    ? tracker.covered
    : undefined;
}

/**
 * The generation's watch inputs that no quiet tracker covers by name and the
 * universal manifest does not prove, in the generation's watch-input order.
 *
 * Capture leaves an input out of tracker coverage when its silence cannot stand
 * for it: a symbolic link or a hard-linked file changes through another name
 * without an event below the watched directory, and a missing or unreadable
 * input can become readable with unchanged metadata. Each such input needs a
 * proof of its own. A recorded missing resolver candidate that the candidate
 * tracker covers needs none, and `direct` adds the absent names a grouped host
 * replays directly.
 *
 * The answer is kept per generation for the coverage sets it was read under, so
 * each quiet delivery costs set lookups only once.
 *
 * @evidence contracts/common.md#principled-implementation Coverage comes from the generation's own tracker sets and universal manifest; an input none of them names is returned for direct proof.
 * @evidence contracts/common.md#clear-and-simple-design The narrow persistent proof and the whole-program notification proof share one definition of an uncovered input.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Silence never stands for an input outside exact coverage, so links and unreadable inputs keep their own proof.
 * @evidence contracts/common.md#meaningful-documentation The prose names why capture leaves inputs uncovered and what the memo is keyed on.
 * @evidence contracts/portability.md#os-neutral-implementation Spellings are compared exactly as capture recorded them; no host path rule is applied here.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the generation's watch inputs with constant-time set lookups, repeated only when a tracker's coverage set changes.
 * @evidence contracts/performance.md#reuse-equivalent-work The result is reused while the generation and the identity of every coverage set stay the same.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A weak map keyed by the generation holds at most one entry per `direct` choice and coverage; it is released with the generation.
 */
export function uncoveredWatchInputs(
  cached: TtscCachedProjectTransform,
  hostValidation: TtscHostInputValidation,
  coverage: TtscQuietWatchCoverage,
  direct: boolean,
): readonly string[] {
  const kept = UNCOVERED_WATCH_INPUTS.get(cached) ?? [];
  const found = kept.find(
    (entry) =>
      entry.direct === direct &&
      entry.coverage.project === coverage.project &&
      entry.coverage.host === coverage.host &&
      entry.coverage.candidate === coverage.candidate,
  );
  if (found !== undefined) return found.inputs;
  const directInputs = new Set(direct ? cached.directExternalInputs : []);
  const inputs = generationWatchInputs(cached)
    .map(({ file }) => file)
    .filter((file) => {
      if (
        hostValidation.covered.has(file) ||
        coverage.project?.has(file) === true ||
        coverage.host?.has(file) === true ||
        directInputs.has(file)
      )
        return false;
      const observation = cached.externalInputObservations?.[file];
      return !(
        coverage.candidate?.has(file) === true &&
        observation?.fileExists === false &&
        Object.keys(observation).length === 1
      );
    });
  UNCOVERED_WATCH_INPUTS.set(cached, [
    ...kept.filter((entry) => entry.direct !== direct),
    { coverage, direct, inputs },
  ]);
  return inputs;
}
