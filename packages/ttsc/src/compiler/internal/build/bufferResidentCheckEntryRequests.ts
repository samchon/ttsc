import { type ResidentCheckRequest } from "../ResidentCheckRequest";
import type { ResidentCheckEntryPlan } from "./ResidentCheckEntryPlan";

/**
 * Retain changes separately for each resident check's configuration position.
 * Duplicate entries may share a sidecar while still needing independent
 * delivery; an earlier failure must not consume a later entry's pending edits.
 * Existing path sets are merged and invalidation is sticky until consumption.
 * The merged request certifies its changes only if both requests did.
 *
 * While an earlier check keeps failing, the names of every cycle gather here.
 * Past {@link LIMIT} of them the request becomes a plain invalidation, which
 * makes a host read every file (samchon/ttsc#2877). The change of one cycle
 * alone is delivered as reported, whatever its size.
 *
 * @param request The cycle's normalized change from `residentCheckRequest`. Its
 *   sorted, distinct path lists are read-only across deliveries.
 * @evidence contracts/common.md#principled-implementation Entry-indexed buffers preserve delivery to every configured check even when process keys coincide; set union and boolean OR retain all pending changes.
 * @evidence contracts/common.md#clear-and-simple-design The outer loop selects resident entries and one private merger owns canonical request construction; process sharing remains separate from delivery ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Buffering follows configured positions rather than deduplicating plugin executions to hide failures; inputs are not patched or mutated.
 * @evidence contracts/common.md#meaningful-documentation The native comment explains duplicate-entry delivery, failure effects and sticky invalidation with separate prose and acknowledgment blocks.
 * @evidence contracts/performance.md#efficient-algorithms A fresh slot copies a constant number of fields. For a deferred slot, normalized lengths bound both lists before any scan. Only a union that fits its remaining budget is sorted.
 * @evidence contracts/performance.md#reuse-equivalent-work Each ready slot shares the cycle's normalized path lists while owning its request fields and consumption independently.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the pending map, with one slot per configured resident entry; consumption or session reset releases it, and paths gathered over several cycles are replaced by an invalidation past a fixed count.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This merger compares supplied path strings as delivery data without interpreting filesystem identity, case policy or native separators; the request adapter and native consumer own those boundaries.
 */
export function bufferResidentCheckEntryRequests(
  pending: Map<number, ResidentCheckRequest>,
  checks: readonly Pick<ResidentCheckEntryPlan, "entryIndex" | "key">[],
  request: ResidentCheckRequest,
): void {
  for (const check of checks) {
    if (check.key === undefined) continue;
    pending.set(
      check.entryIndex,
      mergeResidentCheckRequests(pending.get(check.entryIndex), request),
    );
  }
}

/** The most names a request gathered over several cycles keeps. */
const LIMIT = 1024;

function mergeResidentCheckRequests(
  previous: ResidentCheckRequest | undefined,
  current: ResidentCheckRequest,
): ResidentCheckRequest {
  // The union must contain at least the longer list in each category.
  // A checkout on its own keeps every name, even beyond the queue limit.
  const limit = previous === undefined ? Infinity : LIMIT;
  const reserved = Math.max(
    previous?.external?.length ?? 0,
    current.external?.length ?? 0,
  );
  // Share a lone normalized list. Both delivery paths must still emit the
  // same fields in the same order, including when a Program is invalidated.
  const merge = (
    left: readonly string[] | undefined,
    right: readonly string[] | undefined,
    budget: number,
  ): readonly string[] | undefined => {
    if (Math.max(left?.length ?? 0, right?.length ?? 0) > budget)
      return undefined;
    if (!left?.length) return right ?? [];
    if (!right?.length) return left;
    const paths = new Set(left);
    for (const path of right)
      if (paths.add(path).size > budget) return undefined;
    return [...paths].sort();
  };
  const changed = merge(previous?.changed, current.changed, limit - reserved);
  if (!changed) return { invalidate: true };
  const external = merge(
    previous?.external,
    current.external,
    limit - changed.length,
  );
  if (!external) return { invalidate: true };
  return {
    ...(changed.length === 0 ? {} : { changed }),
    ...(external.length === 0 ? {} : { external }),
    ...(previous?.invalidate === true || current.invalidate === true
      ? { invalidate: true }
      : {}),
    ...((previous === undefined || previous.complete === true) &&
    current.complete === true
      ? { complete: true as const }
      : {}),
  };
}
