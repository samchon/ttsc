import path from "node:path";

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
 * @evidence contracts/common.md#principled-implementation A producer and its waiters are different processes, so all `ttsx` lock owners share these constants and the exact same boundary coordinate checks (`canChange`).
 * @evidence contracts/common.md#clear-and-simple-design The constants and shared boundary helper stand beside the lock factory they belong to.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts `canChange` checks every lock mutation path explicitly instead of omitting the lock root or observer directory.
 * @evidence contracts/common.md#meaningful-documentation Each constant and the boundary helper state their meaning and preconditions.
 * @evidence contracts/portability.md#os-neutral-implementation Constants are platform-neutral and `canChange` joins lock coordinates with native `path.join`.
 * @evidence contracts/performance.md#efficient-algorithms Constants run nothing and `canChange` runs at most 4 predicate checks with early exit.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Directory boundaries can move between attempts and must be rechecked live.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Constants and `canChange` retain nothing.
 */
export namespace ttsxLock {
  /** How long a contender waits before it gives up. It never ends the holder. */
  export const WAIT_MS = 600_000;

  /** Directory inside a held generation with one file for each waiting run. */
  export const WAITERS = "waiters";

  /**
   * Whether every directory that a `ttsx` lock mutates (and optionally
   * `current/observers` before reclamation) satisfies `check`.
   *
   * @param lockDir The lock's root directory.
   * @param check Managed-store boundary predicate; when omitted, all paths
   *   pass.
   * @param includeObservers Set before `reclaim`, which writes below
   *   `current/observers` (#3514).
   */
  export function canChange(
    lockDir: string,
    check?: (directory: string) => boolean,
    includeObservers = false,
  ): boolean {
    if (check === undefined) return true;
    const current = path.join(lockDir, DirectoryLock.CURRENT);
    if (
      !check(lockDir) ||
      !check(current) ||
      !check(path.join(lockDir, DirectoryLock.RETIRED))
    )
      return false;
    return (
      !includeObservers || check(path.join(current, DirectoryLock.OBSERVERS))
    );
  }
}
