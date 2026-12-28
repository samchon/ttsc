import { HeldTerminationSignals } from "../system/process/HeldTerminationSignals";

/**
 * The pauses of one wait for a directory lock, which grow from one millisecond
 * to {@link LONGEST_MS}.
 *
 * A lock is released without waking its waiters, so a waiter sleeps on for up
 * to one pause after the lock is free. Most waits are for a few milliseconds:
 * every ttsx run holds the lock of its cache directory briefly at its start and
 * its end, and a reader keeps a held generation from being renamed on Windows
 * for one file read. With a constant pause of 50 milliseconds, each of these
 * cost the second of two runs all 50 (samchon/ttsc#2423). A pause as long as
 * all pauses before it wastes at most as much time as the lock was really held,
 * and a long build is still polled at the longest pause.
 *
 * @param sleep Blocks this thread for the given milliseconds. The default sets
 *   held termination listeners aside meanwhile, as every blocked wait must.
 * @returns A function that performs the next pause, cut to `limit` when the
 *   caller's remaining budget is shorter.
 * @evidence contracts/common.md#principled-implementation Doubling keeps the time slept after a release in proportion to the time waited before it, and the cap keeps the long wait at its former rate.
 * @evidence contracts/common.md#clear-and-simple-design One counter per wait, shared by every lock wait instead of a constant in each loop.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A pause never decides ownership; each caller observes the lock again after it.
 * @evidence contracts/common.md#meaningful-documentation The prose states why waiters oversleep, which waits are short and what the growth bounds.
 * @evidence contracts/portability.md#os-neutral-implementation The shared blocking wait behaves alike on every platform; a coarser system timer only lengthens a pause.
 * @evidence contracts/performance.md#efficient-algorithms A lock held for d milliseconds is asked about log2(d) times up to 50 milliseconds and once every 50 after that.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each wait starts with its own shortest pause.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The closure holds one number and one four-byte cell.
 */
export function createLockPause(
  sleep: (milliseconds: number) => void = blockingSleep(),
): (limit?: number) => void {
  let next = 1;
  return (limit = LONGEST_MS) => {
    sleep(Math.min(next, limit));
    next = Math.min(next * 2, LONGEST_MS);
  };
}

/** The longest time between two looks at a lock, in milliseconds. */
const LONGEST_MS = 50;

function blockingSleep(): (milliseconds: number) => void {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  return (milliseconds) =>
    void HeldTerminationSignals.wait(cell, 0, 0, milliseconds);
}
