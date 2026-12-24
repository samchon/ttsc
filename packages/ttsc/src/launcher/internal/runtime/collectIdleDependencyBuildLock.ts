import path from "node:path";

import { removeLockLeftovers } from "../../../internal/removeLockLeftovers";
import { DependencyBuildLockProtocol } from "./DependencyBuildLockProtocol";
import { inspectDependencyBuildLock } from "./inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "./reclaimDependencyBuildLock";

/**
 * Take from a dependency build lock nobody used for long what ended processes
 * left in it, so that the emptied directory can be removed.
 *
 * Ordinarily the next user of a lock recovers it. A lock that is never used
 * again would keep the generation of a killed holder, its tombstones and its
 * unpublished candidates forever. Everything is recovered by the proofs the
 * next user would need; nothing is taken because of the lock's age.
 *
 * Retiring a killed holder's generation records this process as its observer.
 * That tombstone therefore leaves with a later pass, once this process ended.
 *
 * @param lockDir The lock's directory.
 * @param now The caller's clock in milliseconds.
 * @evidence contracts/common.md#principled-implementation The shared inspector authorizes the retirement and the shared collector the removal of history; a held lock ends the operation.
 * @evidence contracts/common.md#clear-and-simple-design The protocol's own recovery steps run in their usual order, without a rule for idle locks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Idleness selects the locks to look at and proves nothing about their holders.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the next user is not enough and why a retired generation needs another pass.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The shared inspector, retirement and removals own the platform differences.
 * @evidence contracts/performance.md#efficient-algorithms One observation, at most one retirement, one listing of the lock and two of its history.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Recovery is an effect on current state.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Bounds what killed processes leave in locks of builds that are never requested again; a holder of another process table that cannot be proven ended keeps its lock.
 */
export function collectIdleDependencyBuildLock(
  lockDir: string,
  now: number,
): void {
  const observed = inspectDependencyBuildLock(lockDir, now);
  if (observed.state === "active") return;
  if (observed.state === "abandoned")
    reclaimDependencyBuildLock(lockDir, observed.fence);
  DependencyBuildLockProtocol.collectRetiredGenerations(lockDir);
  removeLockLeftovers(lockDir);
  removeLockLeftovers(
    path.join(lockDir, DependencyBuildLockProtocol.DEP_BUILD_LOCK_RETIRED_DIR),
  );
}
