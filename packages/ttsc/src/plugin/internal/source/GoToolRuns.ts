/**
 * How many Go commands this process has started.
 *
 * A Go command can take long and can change what a toolchain observation saw,
 * so observations may be shared only between two points that no Go command
 * separates. The one owner of Go launches (`spawnGoTool`) counts here, and a
 * holder of shared observations compares the count.
 *
 * @evidence contracts/common.md#principled-implementation The launch owner counts every command before it starts, so an unchanged count means that no Go command began in between.
 * @evidence contracts/common.md#clear-and-simple-design One number replaces a notification through every caller that can reach Go.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The count grants no validity by itself; it only ends a sharing.
 * @evidence contracts/common.md#meaningful-documentation The comment states why Go separates two observations and who counts.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation An integer has no platform behavior.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members own their single operation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The holder of the observations decides their reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One number per process.
 */
export namespace GoToolRuns {
  /**
   * The number of Go commands started so far.
   *
   * @evidence contracts/common.md#principled-implementation Returns the launch owner's own count.
   * @evidence contracts/common.md#clear-and-simple-design A holder compares two values and needs no subscription.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The number names no command and claims no result.
   * @evidence contracts/common.md#meaningful-documentation The comment names what is counted.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An integer has no platform behavior.
   * @evidence contracts/performance.md#efficient-algorithms One read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides what an unchanged count allows.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The getter retains nothing.
   */
  export function count(): number {
    return started;
  }

  /**
   * Count one Go command that is about to start.
   *
   * @evidence contracts/common.md#principled-implementation The launch owner calls it before the command, so a failed launch also ends a sharing.
   * @evidence contracts/common.md#clear-and-simple-design One increment.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts It is called by the launch owner alone, never by a caller that expects a launch.
   * @evidence contracts/common.md#meaningful-documentation The comment states when it is called.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An integer has no platform behavior.
   * @evidence contracts/performance.md#efficient-algorithms One increment beside a process start.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Counting shares nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One number per process.
   */
  export function begin(): void {
    ++started;
  }

  let started = 0;
}
