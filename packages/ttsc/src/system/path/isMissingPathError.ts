/**
 * Whether an error of a file operation says that the path or one of its parents
 * does not exist. A refused access proves nothing about that and answers no,
 * and so does a thrown value that is no error of the system.
 *
 * Below a regular file POSIX says `ENOTDIR` where Windows says `ENOENT`. A
 * caller that knows only the second one gives two answers for one state
 * (samchon/ttsc#3600).
 *
 * @evidence contracts/common.md#principled-implementation The two codes are what every system reports for a missing entry and for a parent that is no directory.
 * @evidence contracts/common.md#clear-and-simple-design One question for every caller that takes absence for an answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No other failure is taken for absence.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a refusal means and why there are two codes.
 * @evidence contracts/portability.md#os-neutral-implementation Node gives the errors of each system these codes.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Two comparisons.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The error is at hand.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
