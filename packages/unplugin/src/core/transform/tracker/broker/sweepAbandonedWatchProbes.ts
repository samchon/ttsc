import fs from "node:fs";
import path from "node:path";
import { ProcessIdentity } from "ttsc/internal/process";

import { processIsGone } from "../../utils/processIsGone";
import { WATCH_PROBE_DIRECTORY_PREFIX } from "./WATCH_PROBE_DIRECTORY_PREFIX";

/**
 * Attempt removal of recognized probe-name entries below `parent` whose named
 * owner is gone.
 *
 * A process removes its own probe directory when it exits, but a killed process
 * may not. Only a namespace entry whose owner `processIsGone` declares gone is
 * removed: a live owner, one this process may not signal, one of another
 * process table whose directory was used within a day, and a name without an
 * owner are left alone (samchon/ttsc#2521). Names follow the adapter's probe
 * convention; this scan does not separately stat entry kind or prove filesystem
 * ownership, and liveness/deletion are not one atomic operation. A process
 * creates its directory again when it next needs it.
 *
 * @param parent The tool cache the broker is about to name its own probe
 *   directory in.
 * @evidence contracts/common.md#principled-implementation
 *   Probe namespace ownership and the named owner's end authorize stale cleanup;
 *   live, inaccessible and recently active foreign owners retain their directory.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One directory scan applies the namespace and owner checks before removing
 *   an entry; current process cleanup stays with its exit owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Cleanup does not treat arbitrary probe errors as death or delete the current
 *   owner's probe namespace to disguise registration failures.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain killed-owner recovery and conservative liveness
 *   conditions under the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   OS-neutral cleanup uses node:path and the shared owner names; permission
 *   denial remains non-removable rather than an OS-name assumption.
 * @evidence contracts/performance.md#efficient-algorithms
 *   One scan materializes N names and checks their prefix. Each candidate costs
 *   one liveness probe or one stat; selected entries then delegate native
 *   recursive removal over their descendants. Text/native access and removed
 *   subtree work remain beyond N, with O(N) temporary name storage; no global
 *   PID population is enumerated.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Process liveness and stale-directory deletion are current external effects;
 *   a previous sweep cannot authorize a later owner's cleanup.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   A gone owner permits best-effort recursive removal, not certified native
 *   release. Failed listing/removal and live/denied/current/unrecognized owners
 *   remain, so this scan imposes no count/byte bound or historical retry queue.
 *   Only temporary names are held; active probe lifetime belongs to its opener.
 */
export function sweepAbandonedWatchProbes(
  parent: string,
  prefix: string = WATCH_PROBE_DIRECTORY_PREFIX,
  /** Whether the named owner of a directory has ended. */
  gone: (owner: string, directory: string) => boolean = processIsGone,
): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(parent);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    const owner = entry.slice(prefix.length);
    const directory = path.join(parent, entry);
    if (owner === ProcessIdentity.name() || !gone(owner, directory)) continue;
    try {
      fs.rmSync(directory, { force: true, recursive: true });
    } catch {
      // Another process may be removing it at the same moment.
    }
  }
}
