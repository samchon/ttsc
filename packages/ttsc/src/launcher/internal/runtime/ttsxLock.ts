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
   * @evidence contracts/common.md#principled-implementation Every `ttsx` lock owner checks the exact same root, `current`, `retired`, and optional `current/observers` coordinates through one boundary predicate.
   * @evidence contracts/common.md#clear-and-simple-design One shared helper replaces three divergent local boundary checks across runtime admission, dependency admission and runtime directory locking.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every lock mutation path is checked explicitly rather than omitting the lock root or observer directory.
   * @evidence contracts/common.md#meaningful-documentation Parameters specify the lock root, boundary predicate and observer check flag.
   * @evidence contracts/portability.md#os-neutral-implementation Joins lock coordinates with native `path.join`.
   * @evidence contracts/performance.md#efficient-algorithms Fixed 3 or 4 predicate invocations per check with early exit on refusal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Directory boundaries can move between attempts and must be rechecked live.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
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
