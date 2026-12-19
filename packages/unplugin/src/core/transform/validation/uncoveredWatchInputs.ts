import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { pathIsWithin } from "../filesystem/pathIsWithin";
import type { TtscProjectMutationTracker } from "../tracker/TtscProjectMutationTracker";
import { generationWatchInputs } from "../watch/generationWatchInputs";
import type { TtscHostInputValidation } from "./TtscHostInputValidation";

/**
 * One generation's uncovered inputs, kept for the coverage they were read
 * under.
 */
interface UncoveredWatchInputs {
  readonly coverage: TtscSilentWatchCoverage;
  readonly direct: boolean;
  readonly inputs: readonly string[];
}

const UNCOVERED_WATCH_INPUTS = new WeakMap<
  TtscCachedProjectTransform,
  UncoveredWatchInputs[]
>();

/**
 * The inputs each tracker's silence stands for, present only while that tracker
 * proves anything at all.
 *
 * @evidence contracts/common.md#principled-implementation Each member is a set {@link silentTrackerCoverage} returned for its tracker.
 * @evidence contracts/common.md#clear-and-simple-design One record names the three trackers whose coverage a proof consults.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent member covers nothing; it never means every input.
 * @evidence contracts/common.md#meaningful-documentation The summary states when a member is present.
 * @evidence contracts/portability.md#os-neutral-implementation Members hold spellings exactly as capture recorded them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   A data shape with no behavior.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   A data shape; each set is the tracker's own covered set or the derived set
 *   kept for its tracker's state, shared by reference.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It owns no set; each stays owned by its tracker or by the derivation kept
 *   for that tracker.
 */
export interface TtscSilentWatchCoverage {
  readonly project?: ReadonlySet<string>;
  readonly host?: ReadonlySet<string>;
  readonly candidate?: ReadonlySet<string>;
}

/** One tracker's silent coverage, kept for the state it was derived from. */
interface SilentTrackerCoverage {
  readonly covered: ReadonlySet<string>;
  readonly unproven: ReadonlySet<string> | undefined;
  readonly changes: ReadonlySet<string>;
  readonly changed: number;
  readonly inputs: ReadonlySet<string>;
}

const SILENT_TRACKER_COVERAGE = new WeakMap<
  TtscProjectMutationTracker,
  SilentTrackerCoverage
>();

/**
 * The spellings one healthy tracker's silence still stands for while it has
 * heard some events or cannot prove some watches delivered: every covered input
 * except those an unproven watch or a recorded change overlaps
 * (samchon/ttsc#1453). It is `undefined` while the tracker as a whole proves
 * nothing: it failed, lost or omitted an event, or heard a membership event.
 *
 * One heard event or one unproven watch withdraws only the inputs it overlaps,
 * so a caller proves the rest by silence instead of reading every input again.
 *
 * @evidence contracts/common.md#principled-implementation An input is kept only when the tracker covers it by name and no unproven watch or recorded change overlaps it, the per-input rule of `trackerProvesInputUnchanged`.
 * @evidence contracts/common.md#clear-and-simple-design One derivation serves every tracker a whole-program proof consults.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed, unverified, omitting or membership-changed tracker returns no coverage, and an overlapped input is never kept.
 * @evidence contracts/common.md#meaningful-documentation The prose states what withdraws one input and what withdraws the tracker.
 * @evidence contracts/portability.md#os-neutral-implementation Overlap goes through the tracker's own filesystem identity when it has one, and lexical containment otherwise.
 * @evidence contracts/performance.md#efficient-algorithms Covered inputs times unproven and changed paths, paid once per tracker state; a tracker with neither returns its own set at constant cost.
 * @evidence contracts/performance.md#reuse-equivalent-work The derived set is reused while the covered set keeps its identity, the unproven watches their members and the add-only change set its identity and size, so callers keyed on its identity reuse their own work too.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A weak map keyed by the tracker holds one derived set, replaced when its state changes and released with the tracker.
 */
export function silentTrackerCoverage(
  tracker: TtscProjectMutationTracker | undefined,
): ReadonlySet<string> | undefined {
  if (
    tracker?.contentAuthoritative !== true ||
    tracker.failed ||
    tracker.unverified === true ||
    tracker.changesOmitted ||
    tracker.membershipChanged ||
    tracker.covered === undefined
  )
    return undefined;
  const covered = tracker.covered;
  const unproven = tracker.unproven;
  if ((unproven?.size ?? 0) === 0 && tracker.changes.size === 0) return covered;
  const kept = SILENT_TRACKER_COVERAGE.get(tracker);
  // Changes are only ever added, so an unchanged size is an unchanged set.
  // Every drain replaces the unproven set, so its members are compared.
  if (
    kept !== undefined &&
    kept.covered === covered &&
    kept.changes === tracker.changes &&
    kept.changed === tracker.changes.size &&
    sameMembers(kept.unproven, unproven)
  )
    return kept.inputs;
  const withdrawn = [...(unproven ?? []), ...tracker.changes];
  const inputs = new Set<string>();
  for (const input of covered) {
    const absolute = path.resolve(input);
    if (
      !withdrawn.some(
        (other) =>
          tracker.overlaps?.(absolute, other) ??
          (pathIsWithin(absolute, other) || pathIsWithin(other, absolute)),
      )
    )
      inputs.add(input);
  }
  SILENT_TRACKER_COVERAGE.set(tracker, {
    covered,
    unproven,
    changes: tracker.changes,
    changed: tracker.changes.size,
    inputs,
  });
  return inputs;
}

function sameMembers(
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined,
): boolean {
  if ((left?.size ?? 0) !== (right?.size ?? 0)) return false;
  for (const member of left ?? [])
    if (right?.has(member) !== true) return false;
  return true;
}

/**
 * The generation's watch inputs that no tracker's silent coverage names and the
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
 * each delivery under unchanged coverage costs set lookups only once.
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
  coverage: TtscSilentWatchCoverage,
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
