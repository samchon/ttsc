import fs from "node:fs";

import { keepDrive } from "./keepDrive";

/**
 * The physical path of an existing entry, as a path that can be opened, handed
 * to the compiler and compared with any other path of the project.
 *
 * It is what `fs.realpathSync.native` answers, links and Windows 8.3 names
 * resolved, except that a file on a mapped network drive stays on its drive
 * ({@link keepDrive}, samchon/ttsc#3717). It throws what that call throws.
 *
 * Use the native call itself only to compare two of its own answers, or for a
 * record whose contract names it, such as `hostInputRealpaths`.
 *
 * @param realpath The native lookup; the system's own by default.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The native lookup decides the entry, and only the name of its share is changed.
 * @evidence contracts/common.md#clear-and-simple-design The lookup and the name are one call each.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed lookup throws and never answers with the spelling it was asked.
 * @evidence contracts/common.md#meaningful-documentation States the difference from the native call and where that call still belongs.
 * @evidence contracts/portability.md#os-neutral-implementation Outside Windows the native answer is returned unchanged.
 * @evidence contracts/performance.md#efficient-algorithms One native request, and further ones only for an entry on a network share.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move, so no earlier answer is kept here.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function nativeRealpath(
  location: string,
  realpath: (location: string) => string = fs.realpathSync.native,
  platform: NodeJS.Platform = process.platform,
): string {
  return keepDrive(location, realpath(location), realpath, platform);
}
