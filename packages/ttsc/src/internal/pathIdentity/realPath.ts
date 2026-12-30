import { nativeRealpath } from "./nativeRealpath";

/**
 * The physical path of an existing entry, or the input itself when it does not
 * resolve.
 *
 * Every caller gets the native spelling, which expands Windows 8.3 names as
 * well as links, so two answers for one entry compare equal. An unresolved
 * input is a spelling to serve, look up or report, and proves no identity: it
 * never authorizes a recursive cleanup.
 *
 * @evidence contracts/common.md#principled-implementation The native resolver states the physical path; a failure keeps the input for the caller's own error instead of claiming an identity.
 * @evidence contracts/common.md#clear-and-simple-design The compiler, the plugin loader and the runtime share one best-effort resolver, and cleanup keeps its stricter one.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No case folding or path-name exception substitutes for the resolution.
 * @evidence contracts/common.md#meaningful-documentation The comment states why the native spelling is used and what an unresolved answer does not prove.
 * @evidence contracts/portability.md#os-neutral-implementation The file system resolves links, junctions and short names on every host.
 * @evidence contracts/performance.md#efficient-algorithms One native request and no further probe after a failure.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move, so no earlier answer is kept here.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function realPath(target: string): string {
  try {
    return nativeRealpath(target);
  } catch {
    return target;
  }
}
