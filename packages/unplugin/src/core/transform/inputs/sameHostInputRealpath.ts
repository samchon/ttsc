import path from "node:path";
import {
  type FilesystemPathIdentityContext,
  resolveFilesystemPath,
} from "ttsc/path-identity";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";
import { pathTraversesSymbolicLink } from "../tracker/pathTraversesSymbolicLink";

/**
 * Whether a recorded physical target and the current one are the same place.
 *
 * Undefined recorded evidence never matches; two failed resolutions represented
 * by null do match. Opaque POSIX byte witnesses compare by their exact
 * representation without being passed to native path operations.
 *
 * One spelling names one target and needs no resolution. Two spellings can
 * still name one target, through letter case or Unicode form, which the
 * identity context decides. The context follows links, and a link put at the
 * recorded path after the compile leads to the current target. The recorded
 * path was physical, so a link on it now means that the input moved
 * (samchon/ttsc#2342).
 *
 * @param recorded The target the compile resolved.
 * @param current The target the same input resolves to now.
 * @param identities Path identity of the observed filesystem.
 * @param filesystem The view the recorded path is inspected through.
 * @evidence contracts/common.md#principled-implementation Absence, resolution failure and resolved identity are distinguished, and a recorded physical path that has become a link no longer names its target.
 * @evidence contracts/common.md#clear-and-simple-design The shared identity context owns native equivalence and the shared link walk owns topology; this adapter combines the two verdicts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Realpath equality does not rely on blanket lowercase, removed separators or consumer-specific spelling exceptions.
 * @evidence contracts/common.md#meaningful-documentation Native prose states undefined and null meaning and why equal identities are not enough.
 * @evidence contracts/portability.md#os-neutral-implementation Comparison uses the context's path grammar, native aliases and directory case policy rather than OS-name case rules; only a Windows root is folded, whose letter case never distinguishes a volume.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Equal spellings cost one text comparison. Otherwise at most two context
 *   resolutions and a key comparison process native path components and text.
 *   Only two spellings of one identity cost one lstat per recorded component.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Both targets use the same supplied context's resolution memo. Its owner
 *   controls the current observation lifetime; this predicate retains no verdict.
 */
export function sameHostInputRealpath(
  recorded: string | null | undefined,
  current: string | null,
  identities: FilesystemPathIdentityContext,
  filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
): boolean {
  if (recorded === current) return true;
  if (recorded === undefined || recorded === null || current === null)
    return false;
  if (recorded.includes("\0") || current.includes("\0")) return false;
  if (
    nativeSpelling(recorded, identities.platform) ===
    nativeSpelling(current, identities.platform)
  )
    return true;
  return (
    pathIdentityKey(recorded, identities) ===
      pathIdentityKey(current, identities) &&
    // The walk starts at the parent of its input, and the recorded path itself
    // can be the new link. Every path grammar accepts this separator.
    !pathTraversesSymbolicLink(`${recorded}/entry`, filesystem, new Map())
  );
}

/** One absolute spelling of a path, whichever separators reported it. */
function nativeSpelling(file: string, platform: NodeJS.Platform): string {
  const resolved = resolveFilesystemPath(file, platform);
  if (platform !== "win32") return resolved;
  const { root } = path.win32.parse(resolved);
  return root.toLowerCase() + resolved.slice(root.length);
}
