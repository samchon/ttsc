import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { pathIsWithin } from "../filesystem/pathIsWithin";
import type { TtscProjectMutationTracker } from "./TtscProjectMutationTracker";
import { settleMutationTrackers } from "./settleMutationTrackers";

/**
 * Single lifecycle and health owner for a generation's three mutation trackers
 * (project walk, universal host inputs, and absent resolution candidates).
 *
 * @evidence contracts/common.md#principled-implementation One owner enumerates, settles, verifies, detaches, closes and evaluates health/coverage across all three tracker slots so no caller omits a tracker or diverges on health rules.
 * @evidence contracts/common.md#clear-and-simple-design Consolidates tracker slot traversal, detach-before-close cleanup, location verification, drain settlement, unverified-gap management and per-input silence proofs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every tracker slot is detached before independent close attempts; failed, unverified or omitted streams never certify silence.
 * @evidence contracts/common.md#meaningful-documentation Prose and member comments document each lifecycle transition and health invariant.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates native identity verification, overlap rules and backend close/drain handles to the trackers themselves without OS-name heuristics.
 * @evidence contracts/performance.md#efficient-algorithms Fixed 3-slot tuple operations without intermediate allocations beyond the small tracker list; location verification shares one seen map across all three trackers.
 * @evidence contracts/performance.md#reuse-equivalent-work Shared location verification and drain settlement reuse per-delivery observations across trackers watching overlapping directories.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Detaches all three tracker fields before independent close attempts and retains no module-level state.
 */
export namespace GenerationTrackers {
  /**
   * Return the generation's three tracker slots in canonical order.
   *
   * @evidence contracts/common.md#principled-implementation Always returns project, host-input, and candidate tracker slots in one canonical order so no caller omits a tracker.
   * @evidence contracts/common.md#clear-and-simple-design Fixed three-element tuple accessor shared by every lifecycle helper.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves undefined slots without fabricating placeholder trackers.
   * @evidence contracts/common.md#meaningful-documentation States canonical three-slot ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure tuple assembly over in-memory references.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time three-element tuple allocation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure field reader with no cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no references beyond the returned tuple.
   */
  export function all(
    cached: TtscCachedProjectTransform,
  ): readonly [
    TtscProjectMutationTracker | undefined,
    TtscProjectMutationTracker | undefined,
    TtscProjectMutationTracker | undefined,
  ] {
    return [
      cached.projectMutationTracker,
      cached.hostInputMutationTracker,
      cached.candidateMutationTracker,
    ];
  }

  /**
   * Detach all three tracker slots from `cached` before attempting independent
   * closure on each, so subsequent checks never trust a tracker whose close
   * failed and a close error never skips closing siblings.
   *
   * @evidence contracts/common.md#principled-implementation Clears all three tracker fields on `cached` before independently closing each handle in its own try/catch.
   * @evidence contracts/common.md#clear-and-simple-design Single cleanup helper used by both notification withdrawal and generation disposal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failing close never leaves any tracker attached or skips closing remaining siblings.
   * @evidence contracts/common.md#meaningful-documentation Explains detach-before-close ordering and sibling isolation.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates OS watch release to each tracker's own `close()` handle.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time check across three slots with early return when none are attached.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Effectful resource release cannot be reused.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Releases all three tracker references and attempts closure on every attached handle.
   */
  export function detachAndClose(cached: TtscCachedProjectTransform): void {
    const trackers = all(cached);
    if (
      trackers[0] === undefined &&
      trackers[1] === undefined &&
      trackers[2] === undefined
    )
      return;
    cached.projectMutationTracker = undefined;
    cached.hostInputMutationTracker = undefined;
    cached.candidateMutationTracker = undefined;
    for (const tracker of trackers) {
      try {
        tracker?.close();
      } catch {
        // The generation no longer references this tracker; continue closing
        // siblings without propagating cleanup failures into delivery verdicts.
      }
    }
  }

  /**
   * Recheck every watched directory identity across all three trackers, sharing
   * one delivery-local `seen` map so overlapping roots are read once.
   *
   * @evidence contracts/common.md#principled-implementation Invokes `verifyLocations` on all three tracker slots with one shared delivery-local identity map.
   * @evidence contracts/common.md#clear-and-simple-design One coordinator shares directory identity lookups across overlapping tracker scopes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never skips a tracker slot or carries the `seen` map across deliveries.
   * @evidence contracts/common.md#meaningful-documentation Explains per-delivery shared `seen` map scope.
   * @evidence contracts/portability.md#os-neutral-implementation Native directory identity checks stay inside each tracker's `verifyLocations`.
   * @evidence contracts/performance.md#efficient-algorithms Visits each distinct watched directory at most once across all three trackers via the shared `seen` map.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses directory identity probes across overlapping project, host, and candidate trackers within one delivery.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Returns a delivery-local map and retains no module state.
   */
  export function verifyLocations(
    cached: TtscCachedProjectTransform,
  ): Map<string, string | undefined> {
    const seen = new Map<string, string | undefined>();
    for (const tracker of all(cached)) tracker?.verifyLocations?.(seen);
    return seen;
  }

  /**
   * Await drain barriers across all three trackers concurrently.
   *
   * @evidence contracts/common.md#principled-implementation Delegates all three tracker slots to `settleMutationTrackers` so every live watch stream drains before delivery proofs run.
   * @evidence contracts/common.md#clear-and-simple-design Thin coordinator pairing `all(cached)` with `settleMutationTrackers`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never omits a tracker slot or substitutes a timeout for drain settlement.
   * @evidence contracts/common.md#meaningful-documentation States concurrent drain settlement across all three slots.
   * @evidence contracts/portability.md#os-neutral-implementation Platform-specific drain barriers remain inside each tracker backend.
   * @evidence contracts/performance.md#efficient-algorithms Drains up to three trackers concurrently rather than serially.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each delivery requires its own drain barrier.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Holds no state beyond the returned settlement promise.
   */
  export function settle(cached: TtscCachedProjectTransform): Promise<void> {
    return settleMutationTrackers(all(cached));
  }

  /**
   * Whether any of the generation's trackers currently has an unverified gap.
   *
   * @evidence contracts/common.md#principled-implementation Inspects all three tracker slots and returns true as soon as any reports `unverified === true`.
   * @evidence contracts/common.md#clear-and-simple-design Single query over the three tracker slots.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never ignores an unverified gap on any attached tracker.
   * @evidence contracts/common.md#meaningful-documentation States any-slot unverified predicate.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure boolean flag check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time scan over three slots with short-circuit exit.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure state read.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function hasUnverified(cached: TtscCachedProjectTransform): boolean {
    for (const tracker of all(cached)) {
      if (tracker?.unverified === true) return true;
    }
    return false;
  }

  /**
   * Clear unverified gaps on all attached trackers after a full snapshot proof.
   *
   * @evidence contracts/common.md#principled-implementation Resets `unverified = false` on every attached tracker only when invoked after a full snapshot proof succeeds.
   * @evidence contracts/common.md#clear-and-simple-design Single reset loop across all three tracker slots.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Does not clear `failed` or `changesOmitted` flags.
   * @evidence contracts/common.md#meaningful-documentation States that clearing applies only after full snapshot verification.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory flag update.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time loop over three slots.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work State transition with no caching.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function clearUnverified(cached: TtscCachedProjectTransform): void {
    for (const tracker of all(cached)) {
      if (tracker !== undefined) tracker.unverified = false;
    }
  }

  /**
   * Whether one tracker is live, verified, and has omitted no mutation
   * witnesses.
   *
   * @evidence contracts/common.md#principled-implementation Requires defined tracker with `failed === false`, `unverified !== true`, and `changesOmitted === false`.
   * @evidence contracts/common.md#clear-and-simple-design Single health type guard shared across silence and uncovered-input checks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed, unverified, or lossy trackers never pass health checks.
   * @evidence contracts/common.md#meaningful-documentation States all three health preconditions.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure boolean flag inspection.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time conjunction of three boolean properties.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over tracker state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isHealthy(
    tracker: TtscProjectMutationTracker | undefined,
  ): tracker is TtscProjectMutationTracker {
    return (
      tracker !== undefined &&
      !tracker.failed &&
      tracker.unverified !== true &&
      !tracker.changesOmitted
    );
  }

  /**
   * Compare an absolute input path against a tracker event or unproven root.
   *
   * @evidence contracts/common.md#principled-implementation Delegates to the tracker's case/identity-aware `overlaps` callback when present, falling back to symmetric `pathIsWithin` containment.
   * @evidence contracts/common.md#clear-and-simple-design Single overlap helper shared by silence proofs and uncovered-input filters.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves tracker-owned case policy instead of forcing naive string prefix checks.
   * @evidence contracts/common.md#meaningful-documentation States exact precedence of tracker overlap predicate and containment fallback.
   * @evidence contracts/portability.md#os-neutral-implementation Uses tracker overlap semantics or OS-neutral `pathIsWithin`.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time delegation or two path-containment checks.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure path relation check.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function overlaps(
    tracker: TtscProjectMutationTracker,
    absolute: string,
    candidate: string,
  ): boolean {
    return (
      tracker.overlaps?.(absolute, candidate) ??
      (pathIsWithin(absolute, candidate) || pathIsWithin(candidate, absolute))
    );
  }

  /**
   * Whether a healthy authoritative tracker proves one exact input spelling
   * unchanged with no overlapping unproven scope or recorded mutation.
   *
   * @evidence contracts/common.md#principled-implementation Requires a healthy content-authoritative tracker covering the resolved input path with no overlapping unproven root or recorded change.
   * @evidence contracts/common.md#clear-and-simple-design Combines `isHealthy`, covered-set membership, and `overlaps` checks in one owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never trusts rename-only trackers, uncovered paths, or paths overlapping unproven roots or recorded mutations.
   * @evidence contracts/common.md#meaningful-documentation Lists every precondition required for a silence proof.
   * @evidence contracts/portability.md#os-neutral-implementation Resolves path via Node `path.resolve` and delegates platform overlap semantics to `overlaps`.
   * @evidence contracts/performance.md#efficient-algorithms O(1) covered-set lookup plus linear scan of unproven roots and recorded changes with immediate short-circuit on overlap.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure check over current tracker state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function provesInputUnchanged(
    tracker: TtscProjectMutationTracker | undefined,
    input: string,
  ): boolean {
    if (!isHealthy(tracker) || tracker.contentAuthoritative !== true)
      return false;
    const absolute = path.resolve(input);
    if (tracker.covered?.has(absolute) !== true) return false;
    for (const directory of tracker.unproven ?? []) {
      if (overlaps(tracker, absolute, directory)) return false;
    }
    for (const changed of tracker.changes) {
      if (overlaps(tracker, absolute, changed)) return false;
    }
    return true;
  }
}
