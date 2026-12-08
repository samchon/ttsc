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
 * A subdirectory no watcher heard is walked only when it changed since the read
 * as well, since an entry appearing in it moves its time; a package folder that
 * existed before costs one metadata read. Anything the walk cannot establish
 * answers that the directories may hold an input: an unknown read start, an
 * unreadable directory, an entry that is neither file nor directory, or more
 * than 1,024 entries below unwatched subdirectories.
 *
 * @evidence contracts/common.md#principled-implementation Compiler-readable names, tracked membership and file times decide; every doubt answers that a listing is needed.
 * @evidence contracts/common.md#clear-and-simple-design One walk over the registered directories answers whether a listing is needed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory names decide nothing; an untracked readable file changed since the read always answers that a listing is needed.
 * @evidence contracts/common.md#meaningful-documentation The comment states the registration window, which entries matter and which doubts answer conservatively.
 * @evidence contracts/portability.md#os-neutral-implementation Directory entries and file times come from Node's native calls on every platform; links and unknown kinds are never followed or assumed.
 * @evidence contracts/performance.md#efficient-algorithms The walk reads each registered directory once and stats only untracked readable entries and unwatched subdirectories; walks below unwatched subdirectories stop at 1,024 entries.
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
  /** Whether the compiler can read a file of this name. */
  readable: (file: string) => boolean;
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
      if (current.unwatched && ++walked > MAX_UNWATCHED_ENTRIES) return true;
      const location = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        if (!input.settled(location) && changedSinceRead(location))
          pending.push({ directory: location, unwatched: true });
      } else if (
        (!entry.isFile() || input.readable(location)) &&
        changedSinceRead(location) &&
        !input.known(location)
      )
        return true;
    }
  }
  return false;
}

const MAX_UNWATCHED_ENTRIES = 1_024;
