import fs from "node:fs";
import path from "node:path";

import { resolveFilesystemPath } from "./resolveFilesystemPath";

/**
 * Name a physical path below the drive or folder it was reached by, where
 * Windows named the network share behind it instead.
 *
 * For a file on a mapped network drive Windows answers
 * `\\server\share\project\a.ts`, not `Z:\project\a.ts`. TypeScript 7.1 opens no
 * network path, although it works on the drive, and nothing else in a project
 * is spelled that way (samchon/ttsc#3717). The first folder on the way to the
 * location that stands for a part of the share holding the file gives the path
 * its name back. Links stay resolved, so two spellings of one file still have
 * one physical path.
 *
 * A location that names the share itself keeps the answer, and so does every
 * path without a share. `\\?\Z:\project` names the drive.
 *
 * @param location The path that was resolved.
 * @param physical The answer of Windows for it.
 * @param realpath Resolves a folder above the location; the system's own by
 *   default.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The share behind each folder is what the system itself answers for that folder, so no drive table and no share name is assumed.
 * @evidence contracts/common.md#clear-and-simple-design One walk from the root of the drive finds the folder, and one relative path names the file below it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the name changes. A path the user names by its share stays one, and the compiler's refusal of it is left to the compiler.
 * @evidence contracts/common.md#meaningful-documentation States why a share cannot be handed on, what keeps its answer and what each parameter supplies.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows names a share for a path on a drive. Its path rules are used explicitly, so every system can judge them.
 * @evidence contracts/performance.md#efficient-algorithms An answer without a share costs one test of its first two characters. A mapped drive costs one more lookup, of its root, and a link to a share one for each folder down to it.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A drive can be mapped anew and a link can move, so no answer is kept here.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function keepDrive(
  location: string,
  physical: string,
  realpath: (location: string) => string = fs.realpathSync.native,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32" || !isNetworkPath(physical)) return physical;
  const named = resolveFilesystemPath(location, "win32").replace(
    /^[a-z]:/,
    (drive) => drive.toUpperCase(),
  );
  if (isNetworkPath(named)) return physical;
  const { root } = path.win32.parse(named);
  let folder = root;
  for (const name of named.slice(root.length).split("\\")) {
    const below = belowShare(folder, physical, realpath);
    if (below !== undefined) return below;
    folder = path.win32.join(folder, name);
  }
  return named;
}

/** Name the file below `folder`, if the share behind the folder holds it. */
function belowShare(
  folder: string,
  physical: string,
  realpath: (location: string) => string,
): string | undefined {
  let share: string;
  try {
    share = realpath(folder);
  } catch {
    // A folder may be closed to this user although a file in it is open.
    return undefined;
  }
  if (!isNetworkPath(share)) return undefined;
  const rest = path.win32.relative(share, physical);
  return rest === ".." || rest.startsWith("..\\") || path.win32.isAbsolute(rest)
    ? undefined
    : path.win32.join(folder, rest);
}

/**
 * Whether Windows reaches a folder through a server, under whatever name.
 *
 * Its answers about the files there can then be some seconds old. On another
 * system the question is never asked, and a folder out of reach is none.
 *
 * @param location The folder, by its drive, through a link or on the share.
 * @param realpath The native lookup; the system's own by default.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The physical path Windows itself answers names the server behind a drive or a link.
 * @evidence contracts/common.md#clear-and-simple-design One lookup and the shared test for such paths decide.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No drive letter is taken for a share.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a caller asks and what the two other cases answer.
 * @evidence contracts/portability.md#os-neutral-implementation The rule holds for Windows alone, and the platform is a parameter.
 * @evidence contracts/performance.md#efficient-algorithms One native lookup, and none on another system.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A drive can be mapped anew between two questions, so no answer is kept.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function isNetworkFolder(
  location: string,
  realpath: (location: string) => string = fs.realpathSync.native,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return false;
  try {
    return isNetworkPath(realpath(location));
  } catch {
    return false;
  }
}

/**
 * A path that begins with a server, or with a device name.
 *
 * @evidence contracts/common.md#principled-implementation Two leading separators are how Windows and the compiler tell such a path.
 * @evidence contracts/common.md#clear-and-simple-design One test serves every rule about shares.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No server, share or drive is named.
 * @evidence contracts/common.md#meaningful-documentation States both kinds of path it accepts.
 * @evidence contracts/portability.md#os-neutral-implementation The caller applies it to Windows paths only, in either separator.
 * @evidence contracts/performance.md#efficient-algorithms Two characters are read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The test is cheaper than any stored answer.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function isNetworkPath(location: string): boolean {
  return /^[\\/]{2}/.test(location);
}
