import { nativeRealpath } from "ttsc/path-identity";

/**
 * Resolve a path's physical target, or `undefined` when it cannot be resolved.
 *
 * Native resolution expands existing alternate names and linked targets. A file
 * on a mapped network drive keeps its drive, because events and the paths of
 * the project name it so. The network share would make every input look like a
 * link out of the project (samchon/ttsc#3717). The returned spelling does not
 * guarantee the spelling of a native event.
 *
 * @param native The native lookup; the system's own by default.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation Native realpath supplies an observed physical target, not a guarantee of event naming; unresolved topology remains undefined.
 * @evidence contracts/common.md#clear-and-simple-design One guarded resolver provides the target without another identity cache or platform rewrite.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed resolution cannot fabricate a target, and short-name expansion comes from the filesystem.
 * @evidence contracts/common.md#meaningful-documentation The prose defines failure and explains the watcher-facing purpose of native resolution.
 * @evidence contracts/portability.md#os-neutral-implementation OS-neutral physical spelling comes from native realpath, including short names and junction targets, with the drive of a mapped share, without universal lowercase or slash replacement.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The call returns before the function does; no handle is retained.
 * @evidence contracts/performance.md#efficient-algorithms One native realpath query performs path-component and link resolution, and only a network share needs further ones; cost follows the supplied path and filesystem topology, not the wrapper's statement count.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call observes the current target by design, so nothing is shared.
 */
export function realpath(
  file: string,
  native?: (location: string) => string,
  platform?: NodeJS.Platform,
): string | undefined {
  try {
    return nativeRealpath(file, native, platform);
  } catch {
    return undefined;
  }
}
