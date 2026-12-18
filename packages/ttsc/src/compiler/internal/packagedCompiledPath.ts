import path from "node:path";

import { packageRootDir } from "./packageRootDir";

/**
 * Resolve a compiled JavaScript asset inside this ttsc installation.
 *
 * Unit tests load ttsc's authored TypeScript directly from `src`, while an
 * installed or built package runs the same modules from `lib`. Anchoring at the
 * package root selects the one shipped compiled location in both cases instead
 * of deriving a package-relative depth from the caller's module.
 *
 * @param segments Path segments below `lib`, such as `register.js` or
 *   `launcher/ttsx.js` passed as separate segments.
 * @evidence contracts/common.md#principled-implementation The shipped package metadata root and its compiled `lib` tree name the actual asset; the caller's source-versus-compiled module depth is not part of that asset identity.
 * @evidence contracts/common.md#clear-and-simple-design One resolver owns compiled package asset placement; narrower consumers add their own fixed subtree.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No source TypeScript path is substituted for an executable JavaScript entry, and no workspace-specific relative depth is assumed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the source-tree and installed-package layouts this resolver spans and the exact root it uses.
 * @evidence contracts/portability.md#os-neutral-implementation `node:path` joins caller-supplied segments under the native package root without shell text, separator literals or URL conversion.
 * @evidence contracts/performance.md#efficient-algorithms Package-root discovery performs a bounded ancestry walk with constant metadata checks per ancestor; joining the fixed prefix and supplied segments is proportional to path text length.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The installed asset can move with package replacement, and this resolver owns no invalidation authority for retaining a prior answer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned string transfers to the caller and no filesystem handle or lookup result is retained.
 */
export function packagedCompiledPath(...segments: readonly string[]): string {
  return path.join(packageRootDir(), "lib", ...segments);
}
