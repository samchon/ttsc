import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../envelope/envelopeGraphIndexes";
import type { TtscDeliveryFrontier } from "./TtscDeliveryFrontier";
import { settleMutationTrackers } from "./settleMutationTrackers";

const PENDING_FRONTIERS = {
  drained: new WeakMap<TtscCachedProjectTransform, TtscDeliveryFrontier>(),
  undrained: new WeakMap<TtscCachedProjectTransform, TtscDeliveryFrontier>(),
};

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
 * A drain that waits out a backend's delivery latency is skipped for a delivery
 * that can prove its own inputs (`narrow`), because reading their metadata is
 * cheaper than waiting: FSEvents delivers after about 100 ms, and a host that
 * loads modules one after another paid that for each (samchon/ttsc#1968). The
 * round then ends after the loop turns an in-process watcher needs, its members
 * treat silence as no proof, and events already heard still count. Above
 * `MAX_UNDRAINED_INPUTS` inputs the wait is the cheaper one.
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
 *   a variable cost. A latency-bound drain is replaced by two loop turns when the
 *   generation's inputs are few enough to read instead.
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
  /** Whether the delivered module's own inputs can prove it. */
  narrow = false,
): Promise<TtscDeliveryFrontier> {
  const trackers = [
    cached.projectMutationTracker,
    cached.hostInputMutationTracker,
    cached.candidateMutationTracker,
  ];
  const drained = !(
    narrow &&
    trackers.some((tracker) => tracker?.drainLatent === true) &&
    envelopeGraphIndexes(envelopeDerivation(cached), cached).memberSpellings
      .size <= MAX_UNDRAINED_INPUTS
  );
  const pending = PENDING_FRONTIERS[drained ? "drained" : "undrained"];
  let frontier = pending.get(cached);
  if (frontier === undefined) {
    frontier = {
      drained,
      inputs: new Set(),
      snapshot: false,
      universal: false,
      walk: false,
    };
    pending.set(cached, frontier);
  }
  try {
    if (drained) await settleMutationTrackers(trackers);
    else
      // One immediate turn for the poll phase and one for its callbacks.
      for (let turn = 0; turn < 2; turn++)
        await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    if (pending.get(cached) === frontier) pending.delete(cached);
  }
  return frontier;
}

/** The inputs whose metadata costs less to read than one FSEvents latency. */
const MAX_UNDRAINED_INPUTS = 8_192;
