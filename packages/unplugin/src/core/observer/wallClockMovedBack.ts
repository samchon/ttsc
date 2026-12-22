/**
 * Ask, each time, whether the wall clock that stamps writes was set back since
 * the last call. It then advanced less than the monotonic one.
 *
 * The first call answers true, because nothing vouches for the time before it.
 * A clock being slewed also answers true at times, which costs one probe.
 *
 * @param read The two clocks in milliseconds, this process's own if omitted.
 * @evidence contracts/common.md#principled-implementation A wall clock that advanced less than the monotonic one was set back, whichever part of the interval it happened in.
 * @evidence contracts/common.md#clear-and-simple-design One closure holds the last readings and answers one question.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Doubt answers true, which costs a fresh clock reference and never trusts an old stamp.
 * @evidence contracts/common.md#meaningful-documentation The comment states the comparison, the first answer and the cost of a false alarm.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Both clocks belong to the JavaScript runtime, and no path or process is involved.
 * @evidence contracts/performance.md#efficient-algorithms Two clock readings and one comparison a call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every call observes the clocks anew.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The closure retains two numbers.
 */
export function wallClockMovedBack(
  read: () => { monotonic: number; wall: number } = () => ({
    monotonic: performance.now(),
    wall: Date.now(),
  }),
): () => boolean {
  let wall = Infinity;
  let monotonic = 0;
  return () => {
    const now = read();
    const moved = now.wall - wall < Math.floor(now.monotonic - monotonic) - 1;
    wall = now.wall;
    monotonic = now.monotonic;
    return moved;
  };
}
