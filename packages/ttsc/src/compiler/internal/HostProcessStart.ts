import { spawn } from "node:child_process";

import type { StartHostProcess } from "./StartHostProcess";

/**
 * Start the resident hosts of one process one after the other.
 *
 * A Windows process receives every inheritable handle its parent holds at that
 * moment. The pipe ends meant for one host are such handles until its start
 * returns, so a host that another thread starts meanwhile would receive them
 * too. The first host's pipes would then stay open as long as the second one
 * lives, and its end could never be proven (samchon/ttsc#2880).
 *
 * The thread that owns the hosts hands {@link lock} to each worker that starts
 * one. A short command of another thread takes no part: it can hold the pipes
 * only until it ends.
 *
 * @evidence contracts/common.md#principled-implementation Creating the inheritable pipe ends, the process and closing the ends all happen inside one synchronous start, so excluding the other starts leaves no moment in which a host can receive foreign ends.
 * @evidence contracts/common.md#clear-and-simple-design One lock and one function that starts under it; every client keeps its own protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No pipe is destroyed early and no deadline is raised: the close of the pipes stays the proof of an end.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the cause, who hands the lock on and which processes stay outside.
 * @evidence contracts/portability.md#os-neutral-implementation Every system takes the same way; where a start leaks no handle the lock only orders the starts.
 * @evidence contracts/performance.md#efficient-algorithms A free lock costs one atomic exchange. A taken one is waited for as long as one process start lasts.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is four shared bytes, and a start that throws releases it too.
 */
export namespace HostProcessStart {
  /**
   * The lock of this thread's hosts and of the workers it was handed to.
   *
   * @evidence contracts/common.md#principled-implementation Shared memory is the one state that every thread of the process sees at once.
   * @evidence contracts/common.md#clear-and-simple-design One 32-bit integer: zero is free, one is taken.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The lock belongs to the starting code and replaces no global operation.
   * @evidence contracts/common.md#meaningful-documentation Native prose states whose hosts it orders.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Shared memory behaves the same on every platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A value runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A value computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Four bytes live as long as the thread's module.
   */
  export const lock: Int32Array = new Int32Array(new SharedArrayBuffer(4));

  /**
   * Make `start` wait for the starts of other threads.
   *
   * @param held The lock of the thread that owns the hosts.
   * @param start The start operation, `spawn` of Node by default.
   * @returns The same operation, run while no other thread runs one.
   * @evidence contracts/common.md#principled-implementation The exchange admits one thread, and the release wakes one that waits.
   * @evidence contracts/common.md#clear-and-simple-design Take, start and release stand in one function.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A thread waits for the release itself instead of a guessed delay.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the result are stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node's own start operation deals with the platform.
   * @evidence contracts/performance.md#efficient-algorithms A waiting thread sleeps instead of polling.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is released when the start returns or throws.
   */
  export function alone(
    held: Int32Array,
    start: StartHostProcess = spawn,
  ): StartHostProcess {
    return (binary, args, options) => {
      while (Atomics.compareExchange(held, 0, 0, 1) !== 0)
        Atomics.wait(held, 0, 1);
      try {
        return start(binary, args, options);
      } finally {
        Atomics.store(held, 0, 0);
        Atomics.notify(held, 0, 1);
      }
    };
  }
}
