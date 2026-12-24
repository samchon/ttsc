/**
 * A command that had to answer within a time limit and did not.
 *
 * It is thrown instead of returned, because its callers read a failed command
 * as an answer: a runtime without features, a directory of unknown case policy.
 * A machine that is only slow would then get another result without a word
 * (samchon/ttsc#2880).
 *
 * @evidence contracts/common.md#principled-implementation The command and the limit that ended it are the whole cause, and the message names both.
 * @evidence contracts/common.md#clear-and-simple-design One class tells a missing answer from a negative one.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No result stands in for the missing answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the error is thrown and what a returned failure would mean.
 * @evidence contracts/portability.md#os-neutral-implementation Node and the process supervisor report a reached limit by the same code on every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms An error type runs no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work An error type grants no reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An error type holds no resource.
 */
export class CommandDeadlineError extends Error {
  /**
   * @param command The program that was stopped.
   * @param milliseconds The time it had.
   */
  public constructor(command: string, milliseconds: number) {
    super(
      `ttsc: "${command}" did not answer within ${milliseconds / 1000} seconds and was stopped`,
    );
    this.name = "CommandDeadlineError";
  }

  /**
   * Throw when the result of a command says that its time limit ended it.
   *
   * @param command The program.
   * @param milliseconds The time it had, or undefined when it had no limit.
   * @param error The error of its result.
   * @evidence contracts/common.md#principled-implementation The code of the result decides, and only for a command that had a limit; a network file can fail by the same code.
   * @evidence contracts/common.md#clear-and-simple-design The piped command and its retry through the broker share one rule.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every other failure stays in the result for its caller to judge.
   * @evidence contracts/common.md#meaningful-documentation The prose states when it throws and what an absent limit means.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports `ETIMEDOUT` on every system, and so does the process supervisor.
   * @evidence contracts/performance.md#efficient-algorithms Two comparisons.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A result is judged once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains nothing.
   */
  public static check(
    command: string,
    milliseconds: number | undefined,
    error: NodeJS.ErrnoException | undefined,
  ): void {
    if (milliseconds !== undefined && error?.code === "ETIMEDOUT")
      throw new CommandDeadlineError(command, milliseconds);
  }
}
