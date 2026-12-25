/**
 * Keep retry limits only for locations still requested by the lane (#3199).
 * An entry watch and a link watch can name the same directory.
 *
 * @param ended Locations whose automatic retry was already used.
 * @param desired Current watches from registration key to location.
 * @param additional Other watches sharing the same retry limit.
 * @evidence contracts/common.md#principled-implementation A location leaving both sets has no continuing registration whose failure should suppress a later retry.
 * @evidence contracts/common.md#clear-and-simple-design The caller supplies each lane's complete selection before narrowing a partial rearm.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Existence on disk cannot establish that the lane still wants a watch.
 * @evidence contracts/common.md#meaningful-documentation States when locations share retry limits.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Uses the exact locations already supplied to each watcher. No path conversion or disk operation occurs.
 * @evidence contracts/performance.md#efficient-algorithms No scan without failures. Otherwise visit each requested location at most once and stop when all limits survive.
 * @evidence contracts/performance.md#reuse-equivalent-work Both registration maps are already available. No second index of healthy locations is built.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Temporary storage is proportional to failures. Unselected locations leave the caller's set.
 */
export function retainWatchRetries(
  ended: Set<string>,
  desired: ReadonlyMap<string, string>,
  additional?: ReadonlyMap<string, string>,
): void {
  if (ended.size === 0) return;
  const retired = new Set(ended);
  for (const location of desired.values())
    if (retired.delete(location) && retired.size === 0) return;
  if (additional !== undefined)
    for (const location of additional.values())
      if (retired.delete(location) && retired.size === 0) return;
  for (const location of retired) ended.delete(location);
}
