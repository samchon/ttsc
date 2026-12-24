import fs from "node:fs";

/**
 * Whether two absolute paths lead to one file, through links, hard links and
 * other spellings.
 *
 * The file system's own number of the file answers, so nothing walks the
 * directories above it. pnpm links the files of one package version into every
 * project from one store, and those copies count as one file here. Some file
 * systems number no file and report zero, which leaves the physical paths to
 * compare. A path that cannot be read is the same file only as the same text.
 *
 * @param left Absolute path.
 * @param right Absolute path.
 * @param stat Reads the numbers of a file, `undefined` for one that is absent.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Device and file number are the file system's identity of a file. Physical
 *   paths decide only where it reports no number.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One predicate serves the checks of the transformer and of the worker.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   A file that cannot be read is never taken for another one.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The prose states what counts as one file, the missing number and the
 *   unreadable path.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node reads the numbers as bigint, because those of NTFS and ReFS exceed a
 *   safe integer. No path is folded by operating system.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Two stats, and two realpaths only without file numbers.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Each Metro config load asks at most three times, and a file can change
 *   between two loads.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Nothing is retained.
 */
export function sameFile(
  left: string,
  right: string,
  stat = (file: string): Pick<fs.BigIntStats, "dev" | "ino"> | undefined =>
    fs.statSync(file, { bigint: true, throwIfNoEntry: false }),
): boolean {
  if (left === right) return true;
  try {
    const one = stat(left);
    const other = one && stat(right);
    if (one === undefined || other === undefined) return false;
    if (one.ino !== 0n && other.ino !== 0n)
      return one.dev === other.dev && one.ino === other.ino;
    return fs.realpathSync.native(left) === fs.realpathSync.native(right);
  } catch {
    return false;
  }
}
