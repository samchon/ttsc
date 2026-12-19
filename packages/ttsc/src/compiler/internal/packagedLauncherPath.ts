import { packagedCompiledPath } from "./packagedCompiledPath";

/**
 * Resolve a compiled launcher asset inside this ttsc installation.
 *
 * Runtime preloads and the `ttsx` launcher are executable JavaScript assets.
 * Unit tests load ttsc's authored TypeScript directly from `src`, where only
 * the `.ts` input exists, while an installed or built package runs the same
 * module from `lib`. Anchoring the asset at the package root selects the one
 * shipped compiled location in both cases instead of deriving a different
 * package-relative depth from the caller's module.
 *
 * @param segments Path segments below `lib/launcher`, such as `ttsx.js` or
 *   `internal/runtimeHookPreload.js` passed as separate segments.
 * @evidence contracts/common.md#principled-implementation The shipped package metadata root and its compiled `lib/launcher` tree name the actual asset; the caller's source-versus-compiled module depth is not part of that asset identity.
 * @evidence contracts/common.md#clear-and-simple-design One resolver owns launcher asset placement for compiler, plugin-loading and launcher consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No source TypeScript path is substituted for a preload or executable JavaScript entry, and no workspace-specific relative depth is assumed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the source-tree and installed-package layouts this resolver spans and the exact root it uses.
 * @evidence contracts/portability.md#os-neutral-implementation `node:path` joins caller-supplied segments under the native package root without shell text, separator literals or URL conversion.
 * @evidence contracts/performance.md#efficient-algorithms Package-root discovery performs a bounded ancestry walk with constant metadata checks per ancestor; joining the fixed prefix and supplied segments is proportional to path text length.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The installed asset can move with package replacement, and this resolver owns no invalidation authority for retaining a prior answer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned string transfers to the caller and no filesystem handle or lookup result is retained.
 */
export function packagedLauncherPath(...segments: readonly string[]): string {
  return packagedCompiledPath("launcher", ...segments);
}
