/**
 * Return a query for the earliest read behind one published membership.
 * A pending root has no read yet. A registration that its first report will
 * answer can ask about the other projects alone (#2018).
 *
 * @param listings The published listings. Only their stale and ownership
 *   fields may change before the next publication.
 * @returns A query accepting whether to skip a pending root. The start is
 *   unknown when no included project exists or any included read is undated.
 *
 * @evidence contracts/common.md#principled-implementation An unknown start cannot certify a file as older than a listing.
 * @evidence contracts/common.md#clear-and-simple-design Each listing publication owns a query and both pending-root policies.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every included project can set the earliest time or make it unknown.
 * @evidence contracts/common.md#meaningful-documentation The pending-root exception and empty selection have explicit meanings.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The query compares numeric timestamps only.
 * @evidence contracts/performance.md#efficient-algorithms Only the first query walks the projects, stopping at an unknown nonpending start.
 * @evidence contracts/performance.md#reuse-equivalent-work A replacement listing map gets a new query even if its file arrays are identical.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the current publication, a timestamp and two flags are held.
 */
export function watchMembershipReadStart(
  listings: ReadonlyMap<string, { pending?: boolean; since?: number }>,
): (skipPending?: boolean) => number | undefined {
  let inspected = false;
  let pending = false;
  let since: number | undefined;
  return (skipPending = false) => {
    if (!inspected) {
      for (const listing of listings.values()) {
        if (listing.pending) {
          pending = true;
          continue;
        }
        const start = listing.since;
        if (start === undefined) {
          since = undefined;
          break;
        }
        since = since === undefined ? start : Math.min(since, start);
      }
      inspected = true;
    }
    return pending && !skipPending ? undefined : since;
  };
}
