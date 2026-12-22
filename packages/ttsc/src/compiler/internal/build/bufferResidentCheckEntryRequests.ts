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
 * @evidence contracts/common.md#principled-implementation Entry-indexed buffers preserve delivery to every configured check even when process keys coincide; set union and boolean OR retain all pending changes.
 * @evidence contracts/common.md#clear-and-simple-design The outer loop selects resident entries and one private merger owns canonical request construction; process sharing remains separate from delivery ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Buffering follows configured positions rather than deduplicating plugin executions to hide failures; inputs are not patched or mutated.
 * @evidence contracts/common.md#meaningful-documentation The native comment explains duplicate-entry delivery, failure effects and sticky invalidation with separate prose and acknowledgment blocks.
 * @evidence contracts/performance.md#efficient-algorithms Each resident entry scans its previous and incoming path lists into Sets and sorts the distinct spellings. Work includes string hashing and sort comparisons; temporary space scales with scanned references and unique paths, repeated separately for each configured delivery position.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This buffer preserves delivery data rather than coordinating shared computation; each configured effectful check still runs separately when due.
 *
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
  const merge = (
    left: readonly string[] | undefined,
    right: readonly string[] | undefined,
  ): string[] => [...new Set([...(left ?? []), ...(right ?? [])])].sort();
  const changed = merge(previous?.changed, current.changed);
  const external = merge(previous?.external, current.external);
  if (previous !== undefined && changed.length + external.length > LIMIT)
    return { invalidate: true };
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
