import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Retire a directory of the ttsx runtime at the cost of one rename, and delete
 * retired directories while a later launcher waits for its program.
 *
 * A run that compiled leaves thousands of emitted files, and removing them
 * before the launcher exited held the user's terminal for nine to twenty-six
 * seconds after the program's last line (samchon/ttsc#1859). The directory is
 * instead renamed into the `.trash` of the cache directory that holds it: the
 * runtime root, beside its run index, so the index lists only runs that may
 * still be live, or the runtime build store. The rename stays within that
 * directory tree and never copies; one that would cross a volume fails, and the
 * caller removes the directory as before. The files are deleted by a launcher
 * whose own program is running, a time it otherwise spends waiting, and the
 * deletion stops when that program ends, so it delays no exit either while the
 * trash is small. Short programs would let it grow for good, so a launcher that
 * finds more than `LIMIT` trees left deletes a few more before it exits
 * (samchon/ttsc#2863).
 *
 * @evidence contracts/common.md#principled-implementation A rename within one volume is an atomic metadata change on every supported filesystem, so a retired tree leaves the run index or the store at once; deletion is ordinary unlinking of a tree no run owns any more.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns the trash location, retirement and draining; callers keep their ownership decisions and call retire where they used to remove.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A rename that fails returns false, and the caller keeps its previous removal; nothing is left unowned and undeletable.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the measured cost this replaces, where the trash lives, who deletes it and when deletion stops.
 * @evidence contracts/portability.md#os-neutral-implementation Node rename, readdir, unlink and rmdir carry native semantics; links inside a retired tree are unlinked as links, never followed.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Retirement and deletion are effects, not reusable results.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace retains nothing; each operation states its lifetime.
 */
export namespace RuntimeTrash {
  /**
   * Name of the trash directory inside the runtime root or the runtime build
   * store. Neither holds anything else under a name starting with a dot.
   */
  export const DIRNAME = ".trash";

  /** How many retired trees may wait for a program that runs long enough. */
  export const LIMIT = 16;

  /**
   * Move `directory` into the trash of `parent`.
   *
   * @param directory A run directory, or a parked build, that no process owns
   *   any more.
   * @param parent The cache directory that holds `directory`: the runtime root
   *   for a run, or the runtime build store for a parked build.
   * @param canChange Current system-cache ownership check for the trash target.
   * @returns Whether the directory was moved; false leaves it in place.
   * @evidence contracts/common.md#principled-implementation The ordinary trash child of the cache directory keeps the rename in one directory tree. An aliased trash entry or a rename across volumes is refused.
   * @evidence contracts/common.md#clear-and-simple-design One rename and a unique name; the caller decides what may be retired.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused rename, such as a file a lingering process holds open on Windows, is reported to the caller instead of being retried or forced.
   * @evidence contracts/common.md#meaningful-documentation Parameters state the ownership premise and the result's meaning.
   * @evidence contracts/portability.md#os-neutral-implementation Native mkdir and rename; the unique name uses only portable characters.
   * @evidence contracts/performance.md#efficient-algorithms One directory creation and one rename, independent of the tree's size.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Retirement is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The retired tree stays in the trash until a drain or `ttsc clean` deletes it; nothing is retained in memory.
   */
  export function retire(
    directory: string,
    parent: string,
    canChange?: (directory: string) => boolean,
  ): boolean {
    try {
      const trash = path.join(parent, DIRNAME);
      if (canChange?.(trash) === false) return false;
      const entry = fs.lstatSync(trash, { throwIfNoEntry: false });
      if (entry !== undefined && !entry.isDirectory()) return false;
      fs.mkdirSync(trash, { recursive: true });
      if (canChange?.(trash) === false) return false;
      fs.renameSync(
        directory,
        path.join(
          trash,
          `${Date.now()}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
        ),
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Delete the trash of `parent` asynchronously, the oldest trees first, until
   * the returned function is called.
   *
   * Files are unlinked a few at a time and directories removed once empty.
   * Stopping lets the operations already started finish, a handful of single
   * file removals, and starts no more, so the caller's process can end at once;
   * what is left is deleted by a later drain. Errors leave their entry for a
   * later drain.
   *
   * @param parent The directory whose trash is deleted.
   * @param canChange Current system-cache ownership check for every directory.
   * @returns A function that stops the deletion, and resolves once it stopped.
   *   Given a number, it lets the deletion go on while more trees than that are
   *   left, for a few trees at most; called again without one, it stops at
   *   once.
   * @evidence contracts/common.md#principled-implementation System callers requalify each directory before traversal and deletion, while an explicit cache delegates authority over the trash to its caller.
   * @evidence contracts/common.md#clear-and-simple-design A depth-first walk with a small concurrency limit and one stop condition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed removal is skipped, not retried in a loop, and recursive removal is not handed to one native call that could not be stopped.
   * @evidence contracts/common.md#meaningful-documentation The prose states the batching, what stopping does and how failures are left.
   * @evidence contracts/portability.md#os-neutral-implementation Directory entry kinds from the native listing do not follow links, so a link is unlinked and its target never visited.
   * @evidence contracts/performance.md#efficient-algorithms One listing per directory and one unlink per file, eight at a time on the thread pool. System callers also recheck native identity and marker ancestry before each batch.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Deletion is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most eight removals are in flight; a directory's names are held while it is walked; stopping releases the walk after those removals settle. A caller that stops at `LIMIT` keeps the trash near that many trees, since it deletes more of them than one run retires.
   */
  export function drain(
    parent: string,
    canChange?: (directory: string) => boolean,
  ): (limit?: number) => Promise<void> {
    // How many trees may stay, once the caller asked for the end.
    let kept: number | undefined;
    // How many trees are left, unknown until the trash is listed.
    let remaining = Infinity;
    let deletedSinceStop = 0;
    const stopped = (): boolean =>
      kept !== undefined &&
      (remaining <= kept || deletedSinceStop >= DELETED_AT_END);
    // Files of one directory are unlinked eight at a time; subdirectories are
    // walked one after another, so no more than eight removals are in flight.
    const removeDirectory = async (directory: string): Promise<void> => {
      if (stopped() || canChange?.(directory) === false) return;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(directory, { withFileTypes: true });
      } catch {
        return;
      }
      const files = entries.filter((entry) => !entry.isDirectory());
      for (let index = 0; index < files.length && !stopped(); index += 8) {
        if (canChange?.(directory) === false) return;
        await Promise.all(
          files
            .slice(index, index + 8)
            .map((entry) =>
              fs.promises
                .unlink(path.join(directory, entry.name))
                .catch(() => undefined),
            ),
        );
      }
      for (const entry of entries) {
        if (stopped()) return;
        if (entry.isDirectory())
          await removeDirectory(path.join(directory, entry.name));
      }
      if (!stopped() && canChange?.(directory) !== false)
        await fs.promises.rmdir(directory).catch(() => undefined);
    };
    const trash = path.join(parent, DIRNAME);
    const removeTrees = async (): Promise<void> => {
      const entry = await fs.promises.lstat(trash);
      if (!entry.isDirectory() || stopped() || canChange?.(trash) === false)
        return;
      // A name starts with the time of its retirement, so the oldest go first.
      const names = (await fs.promises.readdir(trash)).sort();
      remaining = names.length;
      for (const name of names) {
        if (stopped()) return;
        const tree = path.join(trash, name);
        const kind = await fs.promises.lstat(tree).catch(() => undefined);
        if (kind?.isDirectory()) await removeDirectory(tree);
        else if (kind !== undefined && canChange?.(trash) !== false)
          await fs.promises.unlink(tree).catch(() => undefined);
        --remaining;
        if (kept !== undefined) ++deletedSinceStop;
      }
      if (!stopped() && canChange?.(trash) !== false)
        await fs.promises.rmdir(trash);
    };
    const drained = removeTrees().catch(() => undefined);
    return (limit = Infinity) => {
      kept = Math.max(kept ?? 0, limit);
      return drained;
    };
  }

  /**
   * How many trees one drain still deletes after it was asked to end: more than
   * one run retires, so a trash past its limit shrinks with every run, and few
   * enough that a large one does not hold an exit for its whole size.
   */
  const DELETED_AT_END = 4;
}
