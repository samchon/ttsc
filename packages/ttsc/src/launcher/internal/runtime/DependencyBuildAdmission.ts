import path from "node:path";

import { createLockPause } from "../../../internal/createLockPause";
import { runHoldingLock } from "../../../internal/runHoldingLock";
import { formatDuration } from "../../../plugin/internal/source/formatDuration";
import { DirectoryLock } from "../../../system/lock/DirectoryLock";
import type { DependencyBuildGeneration } from "./DependencyBuildGeneration";
import { readDependencyCache } from "./readDependencyCache";
import { ttsxLock } from "./ttsxLock";

/**
 * Admit a dependency builder without interpreting elapsed wait as owner death.
 *
 * @evidence contracts/common.md#principled-implementation Inspection supplies the grounds of an abandonment; the contender's monotonic budget itself grants no right to free the lock.
 * @evidence contracts/common.md#clear-and-simple-design Run owns acquisition and release; wait reports publication and inspected ownership without retiring a generation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Expiration throws instead of granting reclaim authority; only an inspected abandoned fence reaches the retirement operation.
 * @evidence contracts/common.md#meaningful-documentation Public operations distinguish admission budget from holder liveness and state the optional coordination fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Native lock operations and shared cache readers own filesystem semantics; monotonic time measures waiting independently of wall-clock changes.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the run and wait operations that describe their costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Run and wait own cache validation and reuse admission.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Run owns the acquired lease; wait retains only local observations.
 */
export namespace DependencyBuildAdmission {
  /**
   * Observation returned without changing a peer's lock ownership.
   *
   * @evidence contracts/common.md#principled-implementation Built publication, normal release, inspected abandonment and an unusable lock remain distinct states; abandonment names the exact observed generation.
   * @evidence contracts/common.md#clear-and-simple-design A discriminated union requires consumers to handle publication separately from lock reacquisition and reclaim.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts There is no timeout outcome granting a peer retirement authority.
   * @evidence contracts/common.md#meaningful-documentation The native purpose states this result cannot itself change ownership.
   * @evidence contracts/portability.md#os-neutral-implementation Built results carry native generation/root/provenance paths; the other results carry text of the lock, whose owner makes the native observations.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This outcome type selects no processing algorithm; run and wait own observation costs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type describes validated publication or peer state without authorizing independent reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Outcome values acquire no handle or independent history; the waiting caller owns the returned observation.
   */
  export type WaitResult =
    | { outcome: "built"; built: DependencyBuildGeneration.BuiltProject }
    | { outcome: "released" }
    | { outcome: "abandoned"; reason: string; generation: string }
    | { outcome: "unusable"; error: Error };

  /**
   * Run one builder under the lock, or reuse an accepted publication. A lock
   * that cannot be used leaves this run to build without one, since each build
   * publishes a generation of its own. One monotonic budget is checked across
   * attempts and peer turnover, not as a hard deadline for native calls,
   * building or retirement.
   *
   * The build blocks this process and shows no sign of life meanwhile, because
   * the thread for it would take about 14 MiB in every run that builds. When
   * two containers share the cache, ask for the same build at once and it takes
   * over two minutes, the second one therefore takes the lock and builds it as
   * well. Each publishes a generation of its own and releases only its own
   * lease, so either build may end last.
   *
   * @evidence contracts/common.md#principled-implementation Cache validation precedes acquisition and repeats after ownership; retirement receives only an inspected abandoned generation and release receives only this contender's acquired lease.
   * @evidence contracts/common.md#clear-and-simple-design This operation owns admission, budget, cache rechecks and lease lifecycle; wait owns passive observation and runHoldingLock owns release error handling.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Contender expiration throws rather than authorizing retirement; an unusable lock leads to an actual build instead of a fabricated hit.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what an unusable lock leads to and why, and the scope of the checked budget without certifying a hard native deadline.
   * @evidence contracts/portability.md#os-neutral-implementation Shared native lease operations classify filesystem behavior; the timeout uses performance.now rather than OS names or wall-clock subtraction.
   * @evidence contracts/performance.md#efficient-algorithms Each attempt adds reader marker/provenance/path/walk/identity work and native acquisition or inspection costs; fixed coordinates do not bound bytes or native latency. Polls yield instead of spinning, but native retirement and the build callback can outlast the contender budget.
   * @evidence contracts/performance.md#reuse-equivalent-work Publication shape/presence is checked before and after acquisition under cooperative immutable-generation premises. The callback runs after an admitted miss or without a usable lock; this operation does not independently authenticate marker observations or caller cache-key equivalence.
   * @evidence contracts/performance.md#bound-retention-and-release-resources runHoldingLock attempts acquired-lease release on either synchronous work outcome, ignores a false release result and suppresses thrown release errors through the supplied no-op reporter; recovery can remain necessary. No peer lease or historical observation list is retained, while build artifacts, tombstones and partial acquisition state follow their caller/protocol lifetime policies.
   */
  export function run(
    cacheDir: string,
    metaPath: string,
    lockDir: string,
    build: () => DependencyBuildGeneration.BuiltProject,
    timeoutMs = ttsxLock.WAIT_MS,
    canChange?: (directory: string) => boolean,
  ): DependencyBuildGeneration.BuiltProject {
    assertWaitBudget(timeoutMs);
    const lock = ttsxLock(lockDir);
    const startedAt = performance.now();
    for (;;) {
      const reuse = readDependencyCache(cacheDir, metaPath, canChange);
      if (reuse !== null) return reuse;
      const remaining = timeoutMs - (performance.now() - startedAt);
      if (remaining <= 0) throw timeoutError(timeoutMs);
      if (!lockCanChange(lock, canChange)) return build();
      let lease: ReturnType<DirectoryLock["acquire"]>;
      try {
        lease = lock.acquire();
      } catch {
        return build();
      }
      if (typeof lease === "string") {
        const waited = wait(
          cacheDir,
          metaPath,
          lockDir,
          Math.max(0, timeoutMs - (performance.now() - startedAt)),
          canChange,
        );
        if (waited.outcome === "built") return waited.built;
        if (waited.outcome === "unusable") return build();
        if (waited.outcome === "abandoned" && lockCanChange(lock, canChange))
          try {
            if (lock.reclaim(waited.generation) === "busy") return build();
          } catch {
            return build();
          }
        continue;
      }
      const held = lease;
      return runHoldingLock(
        () => {
          const built = readDependencyCache(cacheDir, metaPath, canChange);
          return built ?? build();
        },
        () => {
          if (lockCanChange(lock, canChange)) lock.release(held);
          else held.abandon();
        },
        () => undefined,
      );
    }
  }

  /**
   * Observe publication and peer state, checking the remaining contender budget
   * after cache and ownership reads. This operation never retires a generation;
   * native observations can outlast the budget and return a newly observed
   * publication, release or policy-selected abandonment before its next check.
   *
   * @evidence contracts/common.md#principled-implementation An accepted cache record returns a built result under cooperative publication premises; released observation triggers a second read, and only an inspected abandonment names a generation to free rather than turning contender expiration into authority.
   * @evidence contracts/common.md#clear-and-simple-design This passive operation reports peer state or throws on expiration without acquiring, releasing or retiring a lock.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Elapsed time is never converted into owner-death evidence and wall-clock movement cannot renew the contender budget.
   * @evidence contracts/common.md#meaningful-documentation Native prose states read-before-budget-check ordering and passive observation, without promising a hard native deadline or authenticating holder state.
   * @evidence contracts/portability.md#os-neutral-implementation Native inspection owns peer identity, and performance.now owns elapsed waiting.
   * @evidence contracts/performance.md#efficient-algorithms Each poll delegates marker/provenance/path/walk/identity validation and native generation/owner reads and liveness or age observations. Poll count and native latency are not bounded by fixed coordinates; each sleep uses the smaller of the shared growing pause and the remaining budget, without scanning lock history.
   * @evidence contracts/performance.md#reuse-equivalent-work The shared reader checks publication shape and presence under cooperative generation premises; neither an active observation nor contender elapsed time invents a build result or independently proves caller cache-key equivalence.
   * @evidence contracts/performance.md#bound-retention-and-release-resources This observer owns no lease or filesystem handle and keeps only the current observation and monotonic start time.
   */
  export function wait(
    cacheDir: string,
    metaPath: string,
    lockDir: string,
    timeoutMs: number,
    canChange?: (directory: string) => boolean,
    sleep?: (milliseconds: number) => void,
  ): WaitResult {
    assertWaitBudget(timeoutMs);
    const lock = ttsxLock(lockDir);
    const startedAt = performance.now();
    const pause = createLockPause(sleep);
    for (;;) {
      const reuse = readDependencyCache(cacheDir, metaPath, canChange);
      if (reuse !== null) return { outcome: "built", built: reuse };
      if (!lockCanChange(lock, canChange)) return { outcome: "released" };
      const seen = lock.inspect();
      if (seen.state === "released") {
        const built = readDependencyCache(cacheDir, metaPath, canChange);
        return built !== null
          ? { outcome: "built", built }
          : { outcome: "released" };
      }
      if (seen.state === "invalid")
        return { outcome: "unusable", error: seen.error };
      if (seen.state === "abandoned")
        return {
          outcome: "abandoned",
          reason: seen.reason,
          generation: seen.generation,
        };
      const remaining = timeoutMs - (performance.now() - startedAt);
      if (remaining <= 0) throw timeoutError(timeoutMs);
      pause(remaining);
    }
  }
}

/** Recheck the directories that the lock changes. */
function lockCanChange(
  { directory }: DirectoryLock,
  canChange?: (directory: string) => boolean,
): boolean {
  return (
    canChange === undefined ||
    [DirectoryLock.CURRENT, DirectoryLock.RETIRED].every((name) =>
      canChange(path.join(directory, name)),
    )
  );
}

/** Expiration limits a contender; it never grants retirement authority. */
function timeoutError(timeoutMs: number): Error {
  return new Error(
    `ttsx: dependency build admission timed out after ${formatDuration(timeoutMs)}; the holding generation was not retired`,
  );
}

/** Require a finite nonnegative admission budget before polling. */
function assertWaitBudget(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0)
    throw new RangeError(
      "ttsx: dependency build admission budget must be finite and nonnegative",
    );
}
