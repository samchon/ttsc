import fs from "node:fs";
import path from "node:path";

import { isZombieProcess } from "../../utils/isZombieProcess";
import { WATCH_PROBE_DIRECTORY_PREFIX } from "./WATCH_PROBE_DIRECTORY_PREFIX";

/**
 * Attempt removal of recognized probe-name entries below `parent` when their
 * named process reports ESRCH or has exited uncollected.
 *
 * A process removes its own probe directory when it exits, but a killed process
 * may not. Only a namespace entry named with a process id that the operating
 * system reports as gone (`ESRCH`), or as a zombie its parent never collected,
 * is removed: a live owner, one this process may not signal, and a name without
 * an id are left alone. Names follow the adapter's probe convention; this scan
 * does not separately stat entry kind or prove filesystem ownership, and
 * liveness/deletion are not one atomic operation.
 *
 * @param parent The tool cache the broker is about to name its own probe
 *   directory in.
 * @evidence contracts/common.md#principled-implementation
 *   Probe namespace ownership and an ESRCH result authorize stale cleanup;
 *   live or inaccessible process ids must retain their directory.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One directory scan applies namespace and process-liveness checks before
 *   removing an entry; current process cleanup stays with its exit owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Cleanup does not treat arbitrary kill errors as death or delete the current
 *   owner's probe namespace to disguise registration failures.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain killed-owner recovery and conservative liveness
 *   conditions under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral cleanup uses node:path and the supported process liveness call;
 *   permission denial remains non-removable rather than an OS-name assumption.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One scan materializes N names, checks prefix/decimal text and parses safe
 *   integer PIDs. Each eligible candidate probes current liveness; selected
 *   entries then delegate native recursive removal over their descendants.
 *   Text/native access and removed subtree work remain beyond N, with O(N)
 *   temporary name storage; no global PID population is enumerated.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Process liveness and stale-directory deletion are current external effects;
 *   a previous sweep cannot authorize a later owner's cleanup.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Confirmed ESRCH permits best-effort recursive removal, not certified native
 *   release. Failed listing/removal and live/denied/current/unrecognized owners
 *   remain, so this scan imposes no count/byte bound or historical retry queue.
 *   Only temporary names are held; active probe lifetime belongs to its opener.
 */
export function sweepAbandonedWatchProbes(
  parent: string,
  prefix: string = WATCH_PROBE_DIRECTORY_PREFIX,
): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(parent);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const suffix = entry.slice(prefix.length);
    if (!/^[1-9]\d*$/.test(suffix)) continue;
    const owner = Number(suffix);
    if (!Number.isSafeInteger(owner) || owner === process.pid) {
      continue;
    }
    try {
      process.kill(owner, 0);
      if (!isZombieProcess(owner)) continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
    }
    try {
      fs.rmSync(path.join(parent, entry), { force: true, recursive: true });
    } catch {
      // Another process may be removing it at the same moment.
    }
  }
}
