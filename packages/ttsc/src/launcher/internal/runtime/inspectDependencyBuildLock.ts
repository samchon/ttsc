import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../internal/LockHolder";
import { LockRecord } from "../../../internal/LockRecord";
import { formatDuration } from "../../../plugin/internal/source/formatDuration";
import type { DependencyBuildLockFence } from "./DependencyBuildLockFence";
import type { DependencyBuildLockObservation } from "./DependencyBuildLockObservation";
import { DependencyBuildLockProtocol } from "./DependencyBuildLockProtocol";
import { RuntimeFilesystem } from "./RuntimeFilesystem";

/**
 * Classify the current state of a dependency build lock directory.
 *
 * Unreadable generation identity is active uncertainty. A readable owner is
 * abandoned only when its process certainly ended, or when it belongs to
 * another process table and this process watched it show no sign of life long
 * enough (`LockHolder.ended`). A record a machine crash emptied proves that its
 * holder ended (`LockRecord.lost`). A readable owner naming a different
 * generation proves nothing about this one. An ownerless generation becomes
 * recoverable after the protocol's stale interval. Failed owner
 * read/parse/validation also uses that owner-missing policy; it is not proof
 * that the file or a running process is absent. Reads and age probes are
 * sequential observations, not an atomic snapshot or incarnation lease. `now`
 * is the caller's millisecond timestamp; age follows observed mtime.
 *
 * An abandoned answer is returned only after this process is recorded as an
 * observer inside the generation, so its fence stays guarded by the tombstone
 * until this process is gone. Recording also confirms the generation still
 * holds `current`; otherwise the answer is released. Registration failures
 * other than a vanished generation propagate.
 *
 * @evidence contracts/common.md#principled-implementation Generation identity fences every holder observation; a valid owner requires the shared proof that it ended, while missing owner data uses the explicit stale-generation policy without stealing an unreadable identity.
 * @evidence contracts/common.md#clear-and-simple-design The protocol's record readers and observer registration plus private age and label helpers supply one state classifier; the discriminated result makes recovery authority explicit to callers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No fixture age or broad pid-probe failure marks a valid owner dead; ownerless recovery is the protocol's supported corruption policy rather than a fabricated lease.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe uncertainty and recovery grounds, and the acquisition-order comment explains why an unreadable generation cannot be stolen safely.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs/path and conservative host/pid probes supply observations. Missing-directory age is released, other stat errors yield zero age; owner read errors instead yield no valid owner and can enter the stale-age policy. The shared process identity decides which processes can be probed here.
 * @evidence contracts/performance.md#efficient-algorithms Two record reads, a lost-record check on mismatch and the applicable age or liveness probe avoid history scans. LockHolder bounds the filesystem clock probes. Records have no byte cap. Only an abandoned answer adds one observer registration.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Lock state changes between observations, so an earlier classification cannot replace a fresh recovery decision.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Reads retain no handle. An abandoned answer leaves one observer record per module and generation, which tombstone collection removes once this process is gone; the returned fence transfers an observation without owning the lock.
 */
export function inspectDependencyBuildLock(
  lockDir: string,
  now: number,
): DependencyBuildLockObservation {
  const currentDir = path.join(
    lockDir,
    DependencyBuildLockProtocol.DEP_BUILD_LOCK_CURRENT_DIR,
  );
  const generation = LockRecord.generation(currentDir);
  if (generation === null) {
    if (dependencyLockAgeMs(currentDir, now) === null) {
      return { state: "released" };
    }
    // `current` exists without a readable generation id. Acquisition writes the
    // id into the candidate BEFORE the atomic rename, so this is a transient or
    // corrupt state; keep waiting rather than steal on ambiguous evidence.
    return {
      state: "active",
      owner: "lock generation without a readable id",
      fence: { generation: "" },
    };
  }
  const fence: DependencyBuildLockFence = { generation };
  const owner = DependencyBuildLockProtocol.readOwner(currentDir);
  if (owner?.generation !== generation && LockRecord.lost(currentDir))
    return abandoned(lockDir, fence, "a machine crash emptied its record");
  if (owner !== null) {
    const label = describeDependencyLockOwner(owner);
    if (owner.generation !== generation)
      return {
        state: "active",
        owner: `${label} with unconfirmed generation metadata`,
        fence,
      };
    const ended = LockHolder.ended({
      lockDir,
      generation,
      owner,
      traces: [
        path.join(
          currentDir,
          DependencyBuildLockProtocol.DEP_BUILD_LOCK_OWNER_FILE,
        ),
      ],
      now,
    });
    if (ended !== undefined)
      return abandoned(lockDir, fence, `${label} ${ended}`);
    return { state: "active", owner: label, fence };
  }
  const ageMs = dependencyLockAgeMs(currentDir, now);
  if (ageMs === null) {
    return { state: "released" };
  }
  if (ageMs > DEP_BUILD_LOCK_STALE_MS) {
    return abandoned(
      lockDir,
      fence,
      `lock generation has no ${DependencyBuildLockProtocol.DEP_BUILD_LOCK_OWNER_FILE} and is ${formatDuration(
        ageMs,
      )} old`,
    );
  }
  return {
    state: "active",
    owner: `lock generation with no ${DependencyBuildLockProtocol.DEP_BUILD_LOCK_OWNER_FILE}`,
    fence,
  };
}

const DEP_BUILD_LOCK_STALE_MS = 30_000;

/**
 * Hand out an abandoned fence only after this process is recorded as its
 * observer. Retirement then carries the record into the tombstone, which keeps
 * the fence guarded until this process is gone. A generation retired meanwhile
 * reads as released, so the caller observes again instead of acting.
 */
function abandoned(
  lockDir: string,
  fence: DependencyBuildLockFence,
  reason: string,
): DependencyBuildLockObservation {
  return DependencyBuildLockProtocol.registerObserver(lockDir, fence.generation)
    ? { state: "abandoned", reason, fence }
    : { state: "released" };
}

/** Age of an observed lock directory, or `null` when it no longer exists. */
function dependencyLockAgeMs(
  generationDir: string,
  now: number,
): number | null {
  try {
    return Math.max(0, now - fs.statSync(generationDir).mtimeMs);
  } catch (error) {
    return RuntimeFilesystem.isMissingPathError(error) ? null : 0;
  }
}

function describeDependencyLockOwner(
  owner: DependencyBuildLockProtocol.IOwner,
): string {
  const started =
    owner.startedAt === undefined ? "" : ` started at ${owner.startedAt}`;
  return `pid ${owner.pid} on ${owner.hostname}${started}`;
}
