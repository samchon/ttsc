import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { TtscInputLocations } from "../validation/TtscInputLocations";
import type { TtscDeliveryFrontier } from "./TtscDeliveryFrontier";
import { settleMutationTrackers } from "./settleMutationTrackers";

const PENDING_FRONTIERS = new WeakMap<
  TtscCachedProjectTransform,
  TtscDeliveryFrontier
>();

/**
 * Await the cached trackers' drain operations before persistent validation
 * reads their verdicts.
 *
 * A synchronous edit returns before its watch event is applied, so without this
 * a delivery could validate against a tracker that has not been told yet. Each
 * tracker uses its supplied native drain or the local two-immediate fallback;
 * that fallback is a scheduling opportunity, not independent native delivery
 * proof. Concurrent sibling deliveries share an in-flight tracker drain. Drain
 * rejection aborts the delivery's settlement and does not cancel sibling
 * drains.
 *
 * Returns the drain round the delivery joined (`TtscDeliveryFrontier`): the
 * round pending when it started, or a new one. The round ends when its first
 * member's drains resolve, so its members share metadata proofs made after that
 * (samchon/ttsc#1967).
 *
 * The watched directories' identities are not checked here but by the
 * delivery's synchronous admission (`verifyGenerationLocations`), after its
 * last await, so a directory replaced while the delivery prepared is still
 * caught and its reading is current when a validator reuses it.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Successful aggregate completion precedes admission. Missing backend
 *   delivery premises are not supplied by this adapter; the caller still
 *   decides whether silence has authority.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One three-tracker list drives drainage; directory identity belongs to the
 *   synchronous admission that reads it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The operation does not patch watcher paths or certify a generation from a
 *   timeout alone.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain event ordering and where location verification
 *   moved, under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral delivery uses backend-owned drains.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Three tracker slots are drained concurrently; delegated drain work remains
 *   a variable cost.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   In-flight drainage is shared by concurrent sibling deliveries, and so is
 *   the round record their validators fill with successful metadata proofs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Pending drains retain the cached tracker references until they settle;
 *   the pending round is released by its first member's completion, success
 *   or failure, and lives on only in its members' proof transactions;
 *   rejection does not cancel siblings and no aggregate deadline is supplied.
 *   Tracker owners still control backend task and watcher closure.
 */
export async function settleProjectMutationEvents(
  cached: TtscCachedProjectTransform,
): Promise<TtscDeliveryFrontier> {
  let frontier = PENDING_FRONTIERS.get(cached);
  if (frontier === undefined) {
    frontier = {
      entries: new Set(),
      inputs: new Map(),
      locations: new TtscInputLocations(cached),
      probes: false,
      snapshot: false,
      walk: false,
    };
    PENDING_FRONTIERS.set(cached, frontier);
  }
  try {
    await settleMutationTrackers([
      cached.projectMutationTracker,
      cached.hostInputMutationTracker,
      cached.candidateMutationTracker,
    ]);
  } finally {
    if (PENDING_FRONTIERS.get(cached) === frontier)
      PENDING_FRONTIERS.delete(cached);
  }
  return frontier;
}
