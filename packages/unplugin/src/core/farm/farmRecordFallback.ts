import path from "node:path";

import { PROJECT_RECORD_DIRECTORY } from "../bridge/PROJECT_RECORD_DIRECTORY";
import { fallbackRecordStorage } from "../bridge/fallbackRecordStorage";
import { fallbackToolDirectoryLocation } from "../bridge/fallbackToolDirectoryLocation";
import { farmRelates } from "./farmRelates";

/**
 * The fallback tool directory Farm accepts for a root whose own
 * `node_modules/.cache` cannot hold records, or `undefined` when it accepts
 * none (samchon/ttsc#1480).
 *
 * Farm 1 computes every watch file's path relative to its root and panics on
 * one it cannot relate, such as a file on another Windows drive (measured on
 * Farm 1.7.11: `Invalid relative`). The fallback below this user's validated
 * state directory (`fallbackToolDirectory`) therefore qualifies only where it
 * shares the root's drive. Farm's watcher need not observe it, since the
 * adapter tells Farm of every move itself (`createFarmRecordUpdates`,
 * samchon/ttsc#1942).
 *
 * @param root Farm's configured root.
 * @evidence contracts/common.md#principled-implementation A fallback is usable only when native relative-path semantics relate it to the Farm root, the one watch-file restriction left once the adapter reports record moves itself.
 * @evidence contracts/common.md#clear-and-simple-design The adapter filters the shared user-state fallback provider with the host's one restriction instead of creating another record location policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No drive letter or user directory is hardcoded; rejection follows the host's actual path and watcher capabilities.
 * @evidence contracts/common.md#meaningful-documentation The native comment names the host restriction, where it was measured, and why the watcher's own limits no longer apply.
 * @evidence contracts/portability.md#os-neutral-implementation Containment is decided with path.relative and path.isAbsolute, so a fallback on another Windows drive is refused without comparing drive letters.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Native relative/isAbsolute processing follows root/fallback text. Cold
 *   fallback naming additionally retains native user-state trust setup and
 *   root hashing; a cached name does not certify current writability.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Filters one current root/fallback pair. Naming reuse belongs to the shared
 *   fallback provider; host acceptance and writer capability are separate checks.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own.
 */
export function farmRecordFallback(
  root: string,
  /** Names the fallback of a host root; this user's state by default. */
  locate: typeof fallbackToolDirectoryLocation = fallbackToolDirectoryLocation,
  /** The system whose relative-path rules apply; the running one by default. */
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const fallback = locate(root);
  if (fallback === undefined) return undefined;
  if (!farmRelates(root, fallback, platform)) return undefined;
  return fallbackRecordStorage(
    path.join(fallback, PROJECT_RECORD_DIRECTORY),
    false,
  )
    ? fallback
    : undefined;
}
