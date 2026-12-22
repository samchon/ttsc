import path from "node:path";

import { resolvePhysicalPath } from "../../internal/pathIdentity/resolvePhysicalPath";

/**
 * `target` relative to `cwd`, both as the filesystem names them.
 *
 * The project, its caches, and its outputs resolve to their physical directory,
 * while the cwd is spelled as the user reached it, possibly through a link or
 * macOS's `/var`. Relating two spellings of one directory walks out through the
 * link and back in, so both sides go through the one resolver that names paths
 * physically (`resolvePhysicalPath`).
 *
 * @evidence contracts/common.md#principled-implementation Both sides take the filesystem's own name before they are related.
 * @evidence contracts/common.md#clear-and-simple-design One expression over the shared resolver serves every message that names a path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No known link, such as macOS's `/var`, is special.
 * @evidence contracts/common.md#meaningful-documentation The prose states why two spellings of one directory have to be unified.
 * @evidence contracts/portability.md#os-neutral-implementation The native relative-path operation keeps each platform's grammar and volume rule.
 * @evidence contracts/performance.md#efficient-algorithms Two path resolutions per message.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Links can move between two messages.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only a string is returned.
 */
export function relativeToCwd(cwd: string, target: string): string {
  return path.relative(resolvePhysicalPath(cwd), resolvePhysicalPath(target));
}
