import { DirectoryLock } from "../../../system/lock/DirectoryLock";

/**
 * The lock of a `ttsx` cache: of a dependency build, of one request to the
 * store of runtime builds, or of a whole runtime directory.
 *
 * @param directory The directory of the lock itself.
 * @param system What the lock does its work with; the running system by
 *   default.
 * @evidence contracts/common.md#principled-implementation Every process that shares a cache builds the lock here, so all of them agree on its kind.
 * @evidence contracts/common.md#clear-and-simple-design The three users differ in their directory alone.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts It only states the kind of a lock.
 * @evidence contracts/common.md#meaningful-documentation The summary names the users.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what depends on the system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Nothing is read or written.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The value holds nothing worth sharing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
 */
export function ttsxLock(
  directory: string,
  system?: Partial<DirectoryLock.System>,
): DirectoryLock {
  return new DirectoryLock(directory, {
    label: "ttsx lock",
    system,
    unmarked: true,
  });
}

/**
 * What the users of these locks agree on besides the lock.
 *
 * @evidence contracts/common.md#principled-implementation A producer and its waiters are different processes, so both read these values here.
 * @evidence contracts/common.md#clear-and-simple-design The values stand beside the lock they belong to.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Constants run nothing.
 * @evidence contracts/common.md#meaningful-documentation Each value states its meaning.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The values mean the same on every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constants run nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Constants run nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Constants hold nothing.
 */
export namespace ttsxLock {
  /**
   * How long a contender waits before it gives up. It never ends the holder.
   */
  export const WAIT_MS = 600_000;

  /** Directory inside a held generation with one file for each waiting run. */
  export const WAITERS = "waiters";
}
