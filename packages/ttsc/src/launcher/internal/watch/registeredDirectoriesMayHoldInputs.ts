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
 * on disk, though: a file whose name the watch would hear as one that can move
 * membership, through `include` or through a module resolution alike, that is
 * neither a member, a config, nor an output the program emits, and that changed
 * at or after the read started. A file older than the read was read as it is,
 * and an excluded file stays excluded until something else moves.
 *
 * The walk enters what the registered watchers hear, so the window admits what
 * the steady watch admits and no more (samchon/ttsc#2065). A recursive backend
 * hears every entry below a registered directory, so every subdirectory no
 * watcher heard is walked whatever its own time or name: a directory's time
 * moves only for its direct entries, so a source created in `a/b/c` leaves `a`
 * and `a/b` as they were. A per-directory backend hears only a registered
 * directory's direct entries, and a subdirectory reaches it only by appearing,
 * when the watch inspects what it brought (`inspectCreatedDirectory`). Such a
 * subdirectory, or one an entry was added to, changed at or after the read, so
 * only a subdirectory that did is walked there. An older one, such as a
 * `node_modules` installed before the watch started, holds nothing that backend
 * would ever hear, so its size costs nothing.
 *
 * Anything the walk cannot establish answers that the directories may hold an
 * input: an unknown read start, an unreadable directory, or more than 1,024
 * subdirectories, readable files and other entries below unwatched
 * subdirectories. Under a recursive backend that bound is the only way out of a
 * whole walk: a directory's time records its direct entries alone, and a
 * watcher reports nothing from before its registration, so a write deep in an
 * unwatched tree during the window shows only on that entry itself. The steady
 * watch answers a tree it was never told about the same way, listing for a
 * directory moved in with more entries than it inspects
 * (`inspectCreatedDirectory`). An entry that is neither file nor directory,
 * such as a link, is judged by its own time, since its target is never walked:
 * one that changed at or after the read may name anything, and an older one was
 * read as it is. Files the compiler cannot read cost nothing toward that
 * bound.
 *
 * @evidence contracts/common.md#principled-implementation The backend's reach, the names a watch event would admit, tracked membership and entry times decide, so the window admits what the steady watch admits; every doubt answers that a listing is needed.
 * @evidence contracts/common.md#clear-and-simple-design One walk over the registered directories answers whether a listing is needed; the caller supplies the watch's name rule and backend reach.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory names decide nothing; an untracked readable file or a link changed since the read always answers that a listing is needed.
 * @evidence contracts/common.md#meaningful-documentation The comment states the registration window, which subdirectories each backend reaches, which entries matter and which doubts answer conservatively.
 * @evidence contracts/portability.md#os-neutral-implementation Directory entries and entry times come from Node's native calls on every platform; links and unknown kinds are judged by their own time and never followed.
 * @evidence contracts/performance.md#efficient-algorithms The walk reads each registered directory and each subdirectory it enters once, and stats only unknown readable files, unknown links and, under a per-directory backend, the subdirectories it may enter; that backend enters only subdirectories changed since the read, and below unwatched subdirectories the walk stops at 1,024 entries.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each registration inspects the entries on disk after it, which no earlier answer describes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The answer is a boolean; enumeration handles close inside each native call.
 */
export function registeredDirectoriesMayHoldInputs(input: {
  /** The directories whose watchers were just registered. */
  directories: Iterable<string>;
  /** Entries observed by this watch, including their native kinds. */
  readEntries?: (directory: string) => fs.Dirent[];
  /**
   * Whether a registered directory's watcher hears entries at every depth below
   * it, as a recursive backend does, rather than only its direct entries.
   */
  recursive: boolean;
  /**
   * Whether entries below `directory` need no inspection: a watcher heard them,
   * it is inspected itself, or nothing there is a compiler input.
   */
  settled: (directory: string) => boolean;
  /**
   * Whether `directory` holds members under another letter case of its name.
   * One renamed after the read gives them other names (samchon/ttsc#3689).
   */
  respelled?: (directory: string) => boolean;
  /**
   * Whether `file` is a member, a config or an output the program emits, under
   * this very name.
   */
  known: (file: string) => boolean;
  /** Whether a file of this name may join the Program (`compilerMayReadName`). */
  readable: (file: string) => boolean;
  /**
   * When the entry at `location` itself last changed, not a link's target, or
   * undefined when it vanished.
   */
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
      entries =
        input.readEntries?.(current.directory) ??
        fs.readdirSync(current.directory, { withFileTypes: true });
    } catch (error) {
      // A directory that vanished meanwhile holds nothing.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return true;
    }
    for (const entry of entries) {
      const location = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        if (input.respelled?.(location) === true && changedSinceRead(location))
          return true;
        if (input.settled(location)) continue;
        if (current.unwatched && ++walked > MAX_UNWATCHED_ENTRIES) return true;
        if (input.recursive || changedSinceRead(location))
          pending.push({ directory: location, unwatched: true });
        continue;
      }
      if (entry.isFile() && !input.readable(location)) continue;
      if (current.unwatched && ++walked > MAX_UNWATCHED_ENTRIES) return true;
      // The caller already reconciled tracked files. Only an unknown entry
      // can expose missing membership, whatever its timestamp (#2118).
      if (!input.known(location) && changedSinceRead(location)) return true;
    }
  }
  return false;
}

const MAX_UNWATCHED_ENTRIES = 1_024;
