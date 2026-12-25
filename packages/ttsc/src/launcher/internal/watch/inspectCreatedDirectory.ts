import fs from "node:fs";
import path from "node:path";

import { compilerMayReadName } from "./compilerMayReadName";

/**
 * Whether a directory that appeared below a watched one can already hold
 * something the compiler reads, and the directories a per-directory backend has
 * to watch when it cannot (samchon/ttsc#1973).
 *
 * The compiler reads source, declaration, JavaScript and JSON names and the
 * extensions a content mapper admits, so an empty directory or one of logs and
 * caches moves no membership. Its entries were not announced when it was moved
 * in whole, so they are looked at here; entries created later announce
 * themselves to a recursive backend, or to a watch on each returned directory.
 *
 * Any doubt answers `holds`: a link, whose target is not walked, an entry that
 * is neither file nor directory, an unreadable directory, or more than 1,024
 * entries. A package being installed shows its manifest early, so a large tree
 * rarely costs the whole bound.
 *
 * @evidence contracts/common.md#principled-implementation Compiler-readable names and links decide membership; everything the walk cannot establish answers that the directory may hold an input.
 * @evidence contracts/common.md#clear-and-simple-design One bounded walk yields the membership answer and the directories left to watch.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory names decide nothing, so a cache or dot directory that holds a source is still listed.
 * @evidence contracts/common.md#meaningful-documentation The comment states which names matter, how later entries are heard and which doubts answer conservatively.
 * @evidence contracts/portability.md#os-neutral-implementation Directory entries classify natively on every platform; links and unknown kinds are never followed or assumed.
 * @evidence contracts/performance.md#efficient-algorithms The walk stops at the first compiler-readable entry and at 1,024 entries, independent of the program's size.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each event inspects the directory's current entries, which an earlier answer cannot describe.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result is the caller's; enumeration handles close inside each native call.
 */
export function inspectCreatedDirectory(
  /** The directory the event named. */
  directory: string,
  /** Extensions of the current members, in lower case. */
  extensions: ReadonlySet<string>,
  /** Suffixes the configured content mappers admit, in lower case. */
  mapped: readonly string[] = [],
  /** Entries observed by this watch, including their native kinds. */
  readEntries?: (directory: string) => fs.Dirent[],
): { directories: string[]; holds: boolean } {
  const directories: string[] = [];
  const pending = [directory];
  let entries = 0;
  for (
    let current = pending.pop();
    current !== undefined;
    current = pending.pop()
  ) {
    let listed: fs.Dirent[];
    try {
      listed =
        readEntries?.(current) ??
        fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      // A directory that vanished meanwhile holds nothing.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return { directories, holds: true };
    }
    directories.push(current);
    for (const entry of listed) {
      if (++entries > MAX_ENTRIES) return { directories, holds: true };
      const location = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(location);
      else if (
        !entry.isFile() ||
        compilerMayReadName(
          location,
          (extension) => extensions.has(extension),
          mapped,
        )
      )
        return { directories, holds: true };
    }
  }
  return { directories, holds: false };
}

const MAX_ENTRIES = 1_024;
