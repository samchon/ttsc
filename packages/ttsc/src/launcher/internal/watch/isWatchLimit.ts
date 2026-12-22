/**
 * Whether opening a watch failed because the system grants no more of them:
 * `ENOSPC` for the inotify watches of a user, `EMFILE` for inotify instances
 * and for open descriptors.
 *
 * @evidence contracts/common.md#principled-implementation The native error code names an exhausted resource, so the next registration fails for the same reason whatever its path.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves the owners that stop or retry a registration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No message text is matched.
 * @evidence contracts/common.md#meaningful-documentation The summary names each code and its resource.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports the same codes on every platform that has the limit.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A constant comparison.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant comparison.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function isWatchLimit(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOSPC" || code === "EMFILE";
}
