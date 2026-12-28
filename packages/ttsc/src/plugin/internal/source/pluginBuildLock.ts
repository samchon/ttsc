import path from "node:path";

import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { DirectoryLock } from "../../../system/lock/DirectoryLock";

/**
 * The lock of one key of the plugin binary cache. Whoever builds, hands out or
 * deletes the binary of the key holds it.
 *
 * A cold build delegates to `go build` for up to minutes. When a program fans
 * out into many processes, each inherits the same cold cache and would build
 * the same key at the same instant. One of them builds, and the others wait
 * for its binary.
 *
 * A Go build may outlive its holder. Besides Go's own cache, which any number
 * of builds share, it writes only into its own temporary folder and the output
 * files it was started with, so it cannot touch what a successor builds.
 *
 * Versions before 0.31 locked `<entry>.lock` itself or `<entry>.lock.v2`. The
 * version is part of the key, so none of them builds a key of this one, and
 * nothing asks for their directories (samchon/ttsc#3986).
 *
 * @param entry The cache entry of the key; its lock lies beside it.
 * @param prepare Creates the folder of the entry again when `ttsc clean` removed
 *   it. Without it that removal is an error.
 * @param system What the lock does its work with; the running system by
 *   default.
 * @evidence contracts/common.md#principled-implementation Every process that shares the cache builds the lock here, so all of them agree on its place and its kind.
 * @evidence contracts/common.md#clear-and-simple-design The function states what a plugin build needs, and `DirectoryLock` owns how a lock is taken and freed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A build must not run twice, so no silence ends a holder that can be asked or that nobody can name.
 * @evidence contracts/common.md#meaningful-documentation The prose names the users, why one waits for another and what a build may still do after its holder.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what depends on the system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Nothing is read or written.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The value holds nothing worth sharing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
 */
export function pluginBuildLock(
  entry: string,
  prepare?: () => void,
  system?: Partial<DirectoryLock.System>,
): DirectoryLock {
  return new DirectoryLock(`${entry}${pluginBuildLock.SUFFIX}`, {
    keepsUnnamed: true,
    label: "ttsc plugin build lock",
    prepare,
    system,
    traces: [path.join(pluginBuildLock.CAPTURE, "stderr")],
  });
}

/**
 * What the users of this lock agree on besides the lock.
 *
 * @evidence contracts/common.md#principled-implementation A builder, its waiters and the collector are different processes, so all of them read these values here.
 * @evidence contracts/common.md#clear-and-simple-design The values stand beside the lock they belong to.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The members answer for themselves.
 * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The values mean the same on every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constants run nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Constants run nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Constants hold nothing.
 */
export namespace pluginBuildLock {
  /** What the name of a lock adds to that of its entry. */
  export const SUFFIX = ".lock.v3";

  /** Folder inside a held generation with the output of its Go build. */
  export const CAPTURE = "go-build-output";

  /**
   * Longest wait without output of the build. Go cache maintenance uses the
   * same limit. It never ends a holder.
   */
  export const WAIT_MS = 600_000;

  /** How long a waiter sleeps between two looks at a running build. */
  export const POLL_MS = 50;

  /**
   * Give the lock back after the work under it has ended.
   *
   * A request that lost a command (`SourceNativeRetirement`) keeps its lock,
   * because that command may still write. The lock then stands, with its signs
   * of life, until this process ends.
   *
   * @returns Whether this call freed the lock. False for a lost command, too.
   * @throws What `DirectoryLock.release` throws.
   * @evidence contracts/common.md#principled-implementation Only the end of every command ends the work under the lock.
   * @evidence contracts/common.md#clear-and-simple-design One question before the release that every user of the lock would have to ask.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost command is not taken for a finished one.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the lock stays and how long.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The lock owns what depends on the system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One question besides the release.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A release happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A kept lock ends with this process.
   */
  export function release(
    lock: DirectoryLock,
    lease: Pick<DirectoryLock.Lease, "generation">,
  ): boolean {
    return SourceNativeRetirement.canRelease() && lock.release(lease);
  }
}
