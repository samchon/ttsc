import { LockHolder } from "../../../internal/LockHolder";
import type { DependencyBuildLockLease } from "./DependencyBuildLockLease";
import { DependencyBuildLockProtocol } from "./DependencyBuildLockProtocol";

/**
 * Retire a generation after its holder finishes. Returns false when the
 * caller's boundary refuses mutation or the rename did not happen.
 * A thrown boundary check or retirement error propagates. In all cases the
 * local renewal ends, even when the holder file must stay for recovery.
 *
 * A lease is released once. After a successful retirement its fence is spent,
 * so release collects the lock's tombstones that no holder or observer can use
 * any more, its own among them unless an observer recorded itself there.
 *
 * @evidence contracts/common.md#principled-implementation The acquired lease supplies the exact retirement generation, so a late finalizer cannot release a successor after recovery.
 * @evidence contracts/common.md#clear-and-simple-design The holder adapter uses the same fenced retirement owner as reclaim while accepting the distinct acquisition token.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Release preserves the generation fence instead of deleting whichever directory occupies the shared current name.
 * @evidence contracts/common.md#meaningful-documentation The summary explains the caller's boundary, failures and the end of renewal.
 * @evidence contracts/portability.md#os-neutral-implementation Native lock-path representation and platform rename semantics stay with the shared protocol implementation.
 * @evidence contracts/performance.md#efficient-algorithms The field projection delegates one retirement; actual generation/path text, native mkdir/rename/sibling probes and peer-handle retry/yield work remain part of this call's cost and can grow with contention. A successful retirement adds one collection pass over history that collection keeps bounded by live processes.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Release is a generation-specific ownership effect rather than a reusable computation.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Successful retirement drops the holder and collects spent tombstones. Otherwise the finished holder stops its renewal and closes its descriptor. A failed move can still require recovery.
 */
export function releaseDependencyBuildLock(
  lockDir: string,
  lease: DependencyBuildLockLease,
  canRelease?: () => boolean | void,
): boolean {
  let retired = false;
  try {
    retired =
      canRelease?.() !== false &&
      DependencyBuildLockProtocol.retireDependencyBuildLock(
        lockDir,
        lease.generation,
      );
  } finally {
    if (!retired) LockHolder.stop(lease.generation);
  }
  if (!retired) return false;
  DependencyBuildLockProtocol.collectRetiredGenerations(
    lockDir,
    lease.generation,
  );
  return true;
}
