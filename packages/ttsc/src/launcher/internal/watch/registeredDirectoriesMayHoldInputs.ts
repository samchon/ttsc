import fs from "node:fs";
import path from "node:path";

import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";

/**
 * Whether directories a watch just registered may hold a compiler input that
 * the membership behind the watch never read (samchon/ttsc#2016).
 *
 * Membership is read first and the directories it names are registered after,
 * so an entry created in one of them between the two announced itself to no
 * watcher. A whole listing after every registration closed that window, at the
 * cost of a second compiler run per project whenever a refresh or a build's
 * report brought a new directory. The entries a listing could add are already
 * on disk, though: a compiler-readable file that is neither a member, a config,
 * nor an output the program emits, and that changed at or after the read
 * started. A file older than the read was read as it is, and an excluded file
 * stays excluded until something else moves.
 *
 * A subdirectory no watcher heard is walked whatever its own time: a
 * directory's time moves only for its direct entries, so a source created in
 * `a/b/c` leaves `a` and `a/b` as they were. The walk enters only the
 * subdirectories a listing could enter, so a package or hidden directory the
 * compiler's matcher skips costs nothing however large it is. Anything the walk
 * cannot establish answers that the directories may hold an input: an unknown
 * read start, an unreadable directory, an entry that is neither file nor
 * directory, or more than 1,024 subdirectories and readable files below
 * unwatched subdirectories.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's selectable names and the directories its listing enters, tracked membership and file times decide; every doubt answers that a listing is needed.
 * @evidence contracts/common.md#clear-and-simple-design One walk over the registered directories answers whether a listing is needed; the caller supplies the compiler's rules.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory names decide only through the caller's rule for what a listing enters; an untracked readable file changed since the read always answers that a listing is needed.
 * @evidence contracts/common.md#meaningful-documentation The comment states the registration window, which entries matter and which doubts answer conservatively.
 * @evidence contracts/portability.md#os-neutral-implementation Directory entries and file times come from Node's native calls on every platform; links and unknown kinds are never followed or assumed.
 * @evidence contracts/performance.md#efficient-algorithms The walk reads each registered directory and every unwatched subdirectory a listing could enter once, and stats only untracked readable entries; below unwatched subdirectories it stops at 1,024 entered subdirectories and readable files.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each registration inspects the entries on disk after it, which no earlier answer describes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The answer is a boolean; enumeration handles close inside each native call.
 */
export function registeredDirectoriesMayHoldInputs(input: {
  /** The directories whose watchers were just registered. */
  directories: Iterable<string>;
  /**
   * Whether entries below `directory` need no inspection: a watcher heard them,
   * it is inspected itself, or nothing there is a compiler input.
   */
  settled: (directory: string) => boolean;
  /** Whether `file` is a member, a config or an output the program emits. */
  known: (file: string) => boolean;
  /** Whether a listing could select a file of this name. */
  readable: (file: string) => boolean;
  /** Whether a listing could enter the subdirectory `name` of `directory`. */
  enters: (directory: string, name: string) => boolean;
  /** When `location` last changed, or undefined when it vanished. */
  changedAt: (location: string) => number | undefined;
  /** When the read behind the current membership started, if known. */
  since: number | undefined;
}): boolean {
  const { since } = input;
  if (since === undefined) return true;
  const changedSinceRead = (location: string): boolean => {
    const changedAt = input.changedAt(location);
    return changedAt !== undefined && !changedBeforeRead(changedAt, since);
  };
  let walked = 0;
  const pending: Array<{ directory: string; unwatched: boolean }> = [
    ...input.directories,
  ].map((directory) => ({ directory, unwatched: false }));
  for (
    let current = pending.pop();
    current !== undefined;
    current = pending.pop()
  ) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.directory, { withFileTypes: true });
    } catch (error) {
      // A directory that vanished meanwhile holds nothing.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return true;
    }
    for (const entry of entries) {
      const location = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        if (
          input.settled(location) ||
          !input.enters(current.directory, entry.name)
        )
          continue;
        if (current.unwatched && ++walked > MAX_UNWATCHED_ENTRIES) return true;
        pending.push({ directory: location, unwatched: true });
        continue;
      }
      if (entry.isFile() && !input.readable(location)) continue;
      if (current.unwatched && ++walked > MAX_UNWATCHED_ENTRIES) return true;
      if (changedSinceRead(location) && !input.known(location)) return true;
    }
  }
  return false;
}

const MAX_UNWATCHED_ENTRIES = 1_024;
