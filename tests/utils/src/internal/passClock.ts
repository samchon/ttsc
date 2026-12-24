/**
 * Block until `Date.now` has passed a moment.
 *
 * The product compares its own `Date.now` with the stamp of a file, and the two
 * clocks advance apart. So a case that needs one order of the two asks the
 * clock instead of sleeping. For the clock of a filesystem use
 * `nextFilesystemTick`.
 *
 * @param moment Milliseconds of the wall clock, usually a few ahead at most.
 * @evidence contracts/common.md#principled-implementation The clock the product reads is the one that is asked.
 * @evidence contracts/common.md#clear-and-simple-design One loop around one comparison.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No fixed pause stands for the order of two clocks; a clock that stays behind hangs the case, which the pool ends.
 * @evidence contracts/common.md#meaningful-documentation States why two clocks are compared, and which function asks the other one.
 * @evidence contracts/portability.md#os-neutral-implementation The comparison assumes no resolution of the system's clock.
 * @evidence contracts/performance.md#efficient-algorithms The thread sleeps a millisecond between two looks and returns at the first later one.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call waits for its own moment.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the call.
 */
export function passClock(moment: number): void {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() <= moment) Atomics.wait(cell, 0, 0, 1);
}
