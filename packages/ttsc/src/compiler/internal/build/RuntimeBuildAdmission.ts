import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { HeldTerminationSignals } from "../../../internal/HeldTerminationSignals";
import { LockHolder } from "../../../internal/LockHolder";
import { DependencyBuildLockProtocol } from "../../../launcher/internal/runtime/DependencyBuildLockProtocol";
import { acquireDependencyBuildLock } from "../../../launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../launcher/internal/runtime/releaseDependencyBuildLock";

/**
 * One producer at a time for each runtime build request in a store.
 *
 * Two runs that miss the same request at once would each compile it. The first
 * to miss takes the request's fenced lock (the dependency-build lock protocol)
 * and keeps it until its build is visible in the store, recorded or parked; a
 * run that misses meanwhile waits for that and looks again, so it reuses the
 * build instead of compiling it a second time. A waiter records itself in the
 * held generation, which tells a producer that cannot keep the lock while its
 * program runs to publish at once instead.
 *
 * Admission only saves work. An unusable lock, a refused change or a wait past
 * the protocol's budget leaves the run to build as it would without one, and a
 * producer that dies leaves its generation to the protocol's recovery. A
 * process never waits for a lock it holds itself: a second request of the same
 * build before its publication settled builds without admission.
 *
 * @evidence contracts/common.md#principled-implementation The lock is held exactly from the miss to the moment the build becomes findable, so a waiter that looks again after the release finds it or is the next producer; recovery of a dead producer uses the protocol's own fenced reclamation.
 * @evidence contracts/common.md#clear-and-simple-design Two entries, one blocking for a miss and one non-blocking for an adoption, return the same held handle; the cache owns what happens between taking and releasing it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A wait never grants retirement authority by elapsed time; it ends in a lookup, a recovery the inspector authorized, or a build without admission.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain what the lock covers, the waiter record and every way admission declines.
 * @evidence contracts/portability.md#os-neutral-implementation Node fs/path and the shared lock protocol supply native operations; managed stores check every lock coordinate through the caller's boundary before changing it.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the two entries; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace itself computes nothing; its entries coordinate reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The grouping holds nothing; the held handle documents its release.
 */
export namespace RuntimeBuildAdmission {
  /**
   * The lock of one request, held by this process until its build is findable.
   *
   * @evidence contracts/common.md#principled-implementation The handle carries the acquired lease, so release retires exactly that generation once.
   * @evidence contracts/common.md#clear-and-simple-design Three members: ask whether anyone waits, announce the compile, and release.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Release is idempotent so every path that ends a publication can call it without retiring a successor.
   * @evidence contracts/common.md#meaningful-documentation Member comments state when to call them.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The interface performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Its owner releases it when the build becomes findable or is given up; a process that ends without releasing leaves it to recovery.
   */
  export interface Held {
    /**
     * Whether another run has recorded itself waiting for this build.
     *
     * @evidence contracts/common.md#principled-implementation Waiters record themselves inside the held generation, so its listing answers for this lock alone.
     * @evidence contracts/common.md#clear-and-simple-design One listing gives one boolean.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable listing answers no waiter, which keeps the ordinary deferred publication.
     * @evidence contracts/common.md#meaningful-documentation The summary states what the answer means.
     * @evidence contracts/portability.md#os-neutral-implementation One native directory listing.
     * @evidence contracts/performance.md#efficient-algorithms One listing of a directory holding one entry per waiting module.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Waiters arrive at any time, so each call looks again.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The listing holds no handle.
     */
    waited(): boolean;

    /**
     * Announce that this process now compiles, which blocks it: waiters on
     * another process table see it alive until the release.
     *
     * @evidence contracts/common.md#principled-implementation The shared holder renews its signs from its own thread, which a blocked compile cannot stop.
     * @evidence contracts/common.md#clear-and-simple-design One call at the point where the compile starts; an adoption never pays for it.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A renewal that cannot start withdraws the holder's promise instead of failing the build.
     * @evidence contracts/common.md#meaningful-documentation The summary states when to call it and who needs it.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The shared holder owns the native operations.
     * @evidence contracts/performance.md#efficient-algorithms One thread start for each compiled request.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Showing signs is an effect.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The renewal ends with the release or the process.
     */
    compiling(): void;

    /**
     * Release the lock; later calls do nothing.
     *
     * @evidence contracts/common.md#principled-implementation Release retires exactly the acquired generation through the shared protocol, which also collects tombstones nobody can use.
     * @evidence contracts/common.md#clear-and-simple-design One idempotent operation serves every path that ends a production.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused boundary or failed retirement leaves the generation to recovery rather than deleting it.
     * @evidence contracts/common.md#meaningful-documentation The summary states idempotence.
     * @evidence contracts/portability.md#os-neutral-implementation The shared protocol performs the native rename.
     * @evidence contracts/performance.md#efficient-algorithms One retirement and one collection pass, once.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Release is an ownership effect, not a computation.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Frees the lock and this process's claim on it; a failure leaves the generation for recovery once this process ends.
     */
    release(): void;
  }

  /**
   * Take the lock of a request that missed, or wait for its producer.
   *
   * Returns the held lock when no run is producing the request; `"retry"` once
   * the producer released it, another generation replaced it, or it was found
   * dead and its generation reclaimed, so the caller looks again; or undefined
   * when admission is unavailable and the caller builds without it.
   *
   * @param lockDir The request's lock directory in the store.
   * @param canChange The managed store's boundary, when it has one.
   * @param patience How long to wait and how to pass the time between two
   *   looks; the protocol's budget and polling interval by default.
   * @evidence contracts/common.md#principled-implementation Only a released, replaced or inspector-abandoned generation ends a wait with a lookup, since each means the producer waited for is done; elapsed time ends it with an ordinary build, never with a stolen lock.
   * @evidence contracts/common.md#clear-and-simple-design One acquisition attempt, then one polling loop over the shared inspector, yields one of three outcomes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed acquisition or a refused boundary declines admission instead of being treated as a free lock.
   * @evidence contracts/common.md#meaningful-documentation Native prose names each outcome and what the caller does with it.
   * @evidence contracts/portability.md#os-neutral-implementation Node fs/path and the shared lock owners carry the native work; waiting uses the shared Atomics.wait for the protocol's polling interval, with held termination listeners set aside from before the waiter record so each platform's default signal action ends a blocked launcher.
   * @evidence contracts/performance.md#efficient-algorithms One acquisition; while waiting, one inspection and one 50 ms sleep per poll, and one waiter record per observed generation.
   * @evidence contracts/performance.md#reuse-equivalent-work A run that waits reuses the producer's build through the caller's next lookup instead of compiling it again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The wait is bounded by the protocol's admission budget; the waiter record leaves with the producer's generation.
   */
  export function enter(
    lockDir: string,
    canChange?: (directory: string) => boolean,
    patience: { budgetMs?: number; pause?: () => void } = {},
  ): Held | "retry" | undefined {
    if (HELD.has(lockDir) || !changeable(lockDir, canChange)) return undefined;
    let lease;
    try {
      lease = acquireDependencyBuildLock(lockDir);
    } catch {
      return undefined;
    }
    if (lease !== null) return hold(lockDir, lease, canChange);
    // The wait blocks the event loop, so a launcher's termination listeners
    // could not run before it ends; without them a signal ends it at once. They
    // are set aside before the waiter is recorded, so no signal is caught
    // between that record and the first sleep.
    return HeldTerminationSignals.whileBlocked(() =>
      wait(lockDir, canChange, patience),
    );
  }

  /** {@link enter}'s wait for the producer holding `lockDir`. */
  function wait(
    lockDir: string,
    canChange: ((directory: string) => boolean) | undefined,
    patience: NonNullable<Parameters<typeof enter>[2]>,
  ): "retry" | undefined {
    const startedAt = performance.now();
    let registered: string | undefined;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    const {
      budgetMs = DependencyBuildLockProtocol.DEP_BUILD_LOCK_WAIT_MS,
      pause = () =>
        void HeldTerminationSignals.wait(
          sleeper,
          0,
          0,
          DependencyBuildLockProtocol.DEP_BUILD_LOCK_POLL_MS,
        ),
    } = patience;
    for (;;) {
      let observed;
      try {
        observed = inspectDependencyBuildLock(lockDir, Date.now());
      } catch {
        return undefined;
      }
      if (observed.state === "released") return "retry";
      if (observed.state === "abandoned") {
        if (!changeable(lockDir, canChange)) return undefined;
        try {
          reclaimDependencyBuildLock(lockDir, observed.fence);
        } catch {
          return undefined;
        }
        return "retry";
      }
      // Another generation holding the lock means the producer this run waited
      // for is done, even when this run never saw the lock free between them.
      if (
        registered !== undefined &&
        registered !== "" &&
        registered !== observed.fence.generation
      )
        return "retry";
      if (registered !== observed.fence.generation) {
        registered = observed.fence.generation;
        recordWaiter(lockDir, canChange);
      }
      if (performance.now() - startedAt >= budgetMs) return undefined;
      pause();
    }
  }

  /**
   * Take the lock of a request without waiting: for a run that adopted a parked
   * build and keeps it findable only once it is stored again, and for a run
   * that already waited for a producer whose build it then could not reuse.
   *
   * @param lockDir The request's lock directory in the store.
   * @param canChange The managed store's boundary, when it has one.
   * @returns The held lock, or undefined when another run holds it or admission
   *   is unavailable.
   * @evidence contracts/common.md#principled-implementation An adopter or a builder that takes the lock makes later runs wait for its stored build; one that cannot take it leaves the holder's admission intact.
   * @evidence contracts/common.md#clear-and-simple-design One acquisition attempt with no polling.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Contention and failure both decline rather than waiting on a build this run already has, or a second time for a build it waited for once.
   * @evidence contracts/common.md#meaningful-documentation Native prose states both uses and both undefined cases.
   * @evidence contracts/portability.md#os-neutral-implementation The shared acquisition owner performs the native rename publication.
   * @evidence contracts/performance.md#efficient-algorithms One acquisition attempt.
   * @evidence contracts/performance.md#reuse-equivalent-work Holding the lock lets a concurrent run reuse the adopted build once stored instead of compiling.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller releases the handle when its publication settles.
   */
  export function tryEnter(
    lockDir: string,
    canChange?: (directory: string) => boolean,
  ): Held | undefined {
    if (HELD.has(lockDir) || !changeable(lockDir, canChange)) return undefined;
    try {
      const lease = acquireDependencyBuildLock(lockDir);
      return lease === null ? undefined : hold(lockDir, lease, canChange);
    } catch {
      return undefined;
    }
  }
}

/** The lock directories this process holds, which it must never wait for. */
const HELD = new Set<string>();

/** Directory inside a held generation where waiting runs record themselves. */
const WAITERS_DIR = "waiters";

// One record per loaded module and generation; the token keeps a reused pid or
// another worker's module apart.
const WAITER_TOKEN = crypto.randomBytes(16).toString("hex");

function hold(
  lockDir: string,
  lease: { generation: string },
  canChange?: (directory: string) => boolean,
): RuntimeBuildAdmission.Held {
  let released = false;
  HELD.add(lockDir);
  return {
    waited: () => {
      try {
        return (
          fs.readdirSync(
            path.join(
              lockDir,
              DependencyBuildLockProtocol.DEP_BUILD_LOCK_CURRENT_DIR,
              WAITERS_DIR,
            ),
          ).length !== 0
        );
      } catch {
        return false;
      }
    },
    compiling: () => LockHolder.sustain(lockDir, lease.generation),
    release: () => {
      if (released) return;
      released = true;
      HELD.delete(lockDir);
      try {
        if (changeable(lockDir, canChange))
          releaseDependencyBuildLock(lockDir, lease);
      } catch {
        // The generation stays for recovery once this process is gone.
      }
    },
  };
}

/**
 * Record this run as waiting in the held generation. The directory is created
 * without `recursive`, so a generation retired meanwhile is never recreated as
 * an ownerless `current`; that and any other failure only cost the producer the
 * hint.
 */
function recordWaiter(
  lockDir: string,
  canChange?: (directory: string) => boolean,
): void {
  const waiters = path.join(
    lockDir,
    DependencyBuildLockProtocol.DEP_BUILD_LOCK_CURRENT_DIR,
    WAITERS_DIR,
  );
  if (canChange?.(waiters) === false) return;
  try {
    try {
      fs.mkdirSync(waiters);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return;
    }
    fs.writeFileSync(path.join(waiters, WAITER_TOKEN), "");
  } catch {
    // The producer then defers its publication as it would alone.
  }
}

/** Whether every coordinate the lock protocol changes is inside the store. */
function changeable(
  lockDir: string,
  canChange?: (directory: string) => boolean,
): boolean {
  return (
    canChange === undefined ||
    [
      lockDir,
      path.join(
        lockDir,
        DependencyBuildLockProtocol.DEP_BUILD_LOCK_CURRENT_DIR,
      ),
      path.join(
        lockDir,
        DependencyBuildLockProtocol.DEP_BUILD_LOCK_RETIRED_DIR,
      ),
    ].every((directory) => canChange(directory))
  );
}
