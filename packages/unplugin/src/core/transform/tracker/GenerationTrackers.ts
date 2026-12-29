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
  /** Return the generation's three tracker slots in canonical order. */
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
   */
  export function verifyLocations(
    cached: TtscCachedProjectTransform,
  ): Map<string, string | undefined> {
    const seen = new Map<string, string | undefined>();
    for (const tracker of all(cached)) tracker?.verifyLocations?.(seen);
    return seen;
  }

  /** Await drain barriers across all three trackers concurrently. */
  export function settle(cached: TtscCachedProjectTransform): Promise<void> {
    return settleMutationTrackers(all(cached));
  }

  /** Whether any of the generation's trackers currently has an unverified gap. */
  export function hasUnverified(cached: TtscCachedProjectTransform): boolean {
    for (const tracker of all(cached)) {
      if (tracker?.unverified === true) return true;
    }
    return false;
  }

  /** Clear unverified gaps on all attached trackers after a full snapshot proof. */
  export function clearUnverified(cached: TtscCachedProjectTransform): void {
    for (const tracker of all(cached)) {
      if (tracker !== undefined) tracker.unverified = false;
    }
  }

  /**
   * Whether one tracker is live, verified, and has omitted no mutation
   * witnesses.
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

  /** Compare an absolute input path against a tracker event or unproven root. */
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
