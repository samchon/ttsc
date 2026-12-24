import type { TtscTransformCacheLease } from "./TtscTransformCacheLease";

/**
 * Hold a shared lease for the sessions of one plugin instance, on a host that
 * reports each build phase (samchon/ttsc#2568).
 *
 * A one-shot build is a session of its own, and one instance may run several at
 * once. A watching host repeats its build phases inside one session, which ends
 * where its watcher closes. The lease counts every instance of the process, so
 * an end this instance never began releases nothing.
 *
 * @evidence contracts/common.md#principled-implementation Each session acquires the lease once and releases it once, whatever repeated or unmatched phases the host reports.
 * @evidence contracts/common.md#clear-and-simple-design One counter and one flag separate one-shot builds from the watching session; retention stays with the lease.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unmatched end is ignored because it holds nothing, and it cannot take the hold of another instance.
 * @evidence contracts/common.md#meaningful-documentation The comment states what a session is under each mode and why unmatched ends are harmless.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Counting sessions reads no path, process or platform value.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each call changes one counter or flag.
 * @evidence contracts/performance.md#reuse-equivalent-work Consecutive and concurrent builds keep one lease, so the next one finds the generation the last one compiled.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Every held session is released at its end, and the lease reclaims the cache after the last one.
 */
export function createBuildSessionLease(lease: TtscTransformCacheLease) {
  let builds = 0;
  let watched = false;
  return {
    /** A build phase begins; a watching host's first one begins its session. */
    begin(watching: boolean): void {
      if (watching) {
        if (watched) return;
        watched = true;
      } else builds += 1;
      lease.acquire();
    },
    /** A one-shot build ended. */
    end(): void {
      if (builds === 0) return;
      builds -= 1;
      lease.release();
    },
    /** The watcher closed. */
    close(): void {
      if (!watched) return;
      watched = false;
      lease.release();
    },
  };
}
