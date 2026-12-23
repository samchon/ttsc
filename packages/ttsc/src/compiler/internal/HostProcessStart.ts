import { spawn } from "node:child_process";
import { workerData } from "node:worker_threads";

import type { StartHostProcess } from "./StartHostProcess";

/**
 * Start the resident hosts of one process one after the other.
 *
 * A Windows process receives every inheritable handle its parent holds at that
 * moment. The pipe ends meant for one child are such handles until its start
 * returns, so a host that another thread starts meanwhile would receive them
 * too, and a pipe closes only when its last holder ends (samchon/ttsc#2880).
 *
 * - Another host's pipes would stay open as long as this host lives, and the end
 *   of that other host could never be proven.
 * - A command whose answer is read through pipes would keep its thread waiting as
 *   long as this host lives.
 *
 * Both take {@link lock}: a host for its start, such a command for its whole run
 * (`spawnSyncPiped`), since a synchronous call does not tell when its start is
 * over. The threads of a watch share the lock through {@link handOn}.
 *
 * The compiler and the build of a plugin can run long, so they do not take the
 * lock: a check host would wait for the compiler listing that a watch runs
 * beside it. Where another thread can start a host ({@link shared}) they write
 * to files, and no host can keep their thread waiting. They can still receive a
 * host's pipes and hold them until they end.
 *
 * @evidence contracts/common.md#principled-implementation Creating the inheritable pipe ends, the process and closing the ends all happen inside one synchronous call, so excluding the other calls leaves no moment in which a host can receive foreign pipe ends.
 * @evidence contracts/common.md#clear-and-simple-design One lock for every start that a host must not meet; every client keeps its own protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No pipe is destroyed early and no deadline is raised: the close of the pipes stays the proof of an end.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the cause, both effects, who shares the lock and which processes stay outside.
 * @evidence contracts/portability.md#os-neutral-implementation Every system takes the same way; where a start leaks no handle the lock only orders the starts.
 * @evidence contracts/performance.md#efficient-algorithms A free lock costs one atomic exchange. A taken one is waited for as long as one host start or one short command lasts.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is eight shared bytes, a start that throws releases it too, and a command that holds it has a deadline.
 */
export namespace HostProcessStart {
  /**
   * The lock of this thread: the one its creator handed on, or its own. The
   * first cell is one while the lock is taken. The second is one from the first
   * {@link handOn} on.
   */
  export const lock: Int32Array =
    received(workerData) ?? new Int32Array(new SharedArrayBuffer(8));

  /**
   * The data of a new thread with this thread's lock in it. Only a thread that
   * is never terminated during a command may have it, since such a thread would
   * keep the lock.
   *
   * @param data What the thread is started with.
   * @param held The lock.
   * @evidence contracts/common.md#principled-implementation Worker data keeps shared memory shared, so both threads see one lock, and the lock is marked before the thread exists.
   * @evidence contracts/common.md#clear-and-simple-design One property beside the thread's own data.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No process-wide registry is written, so threads of other code receive nothing.
   * @evidence contracts/common.md#meaningful-documentation The precondition and its reason are stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The function handles memory only.
   * @evidence contracts/performance.md#efficient-algorithms One shallow copy of the thread's data.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Building the data computes nothing reusable.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value belongs to the caller that receives it.
   */
  export function handOn<T extends object>(
    data: T,
    held: Int32Array = lock,
  ): T & { hostStartLock: Int32Array } {
    Atomics.store(held, 1, 1);
    return { ...data, hostStartLock: held };
  }

  /**
   * Whether another thread may start a host while this one waits for a command.
   * Without one, no host starts then, since the starts of one thread never
   * overlap.
   *
   * @param held The lock.
   * @evidence contracts/common.md#principled-implementation Only a thread with the lock starts hosts beside another one, and handing it on is what marks it.
   * @evidence contracts/common.md#clear-and-simple-design The fact stands with the lock, so every thread that has the lock reads it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither the kind of command nor the system stands in for the fact.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the question and why its negative answer holds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Shared memory behaves the same on every platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One cell is read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reading the cell computes nothing reusable.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
   */
  export function shared(held: Int32Array = lock): boolean {
    return Atomics.load(held, 1) !== 0;
  }

  /**
   * The lock that {@link handOn} put into the data of a thread, if any.
   *
   * @param data The data a thread was started with, by whatever code.
   * @evidence contracts/common.md#principled-implementation A thread of other code can carry any data, so only the property with its type counts.
   * @evidence contracts/common.md#clear-and-simple-design The inverse of handOn.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Foreign data is never taken for a lock.
   * @evidence contracts/common.md#meaningful-documentation Whose data the function reads is stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The function handles memory only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One property is read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reading the property computes nothing reusable.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
   */
  export function received(data: unknown): Int32Array | undefined {
    const handed = (data as { hostStartLock?: unknown } | null | undefined)
      ?.hostStartLock;
    return handed instanceof Int32Array ? handed : undefined;
  }

  /**
   * Run `start` while no other thread that shares `held` runs one.
   *
   * @param held The lock.
   * @param start A synchronous start, or a whole synchronous command.
   * @returns What `start` returned.
   * @evidence contracts/common.md#principled-implementation The exchange admits one thread, and the release wakes every one that waits.
   * @evidence contracts/common.md#clear-and-simple-design Take, start and release stand in one function.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A thread waits for the release itself instead of a guessed delay.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the result are stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller's start deals with the platform.
   * @evidence contracts/performance.md#efficient-algorithms A waiting thread sleeps instead of polling.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is released when the start returns or throws.
   */
  export function exclusively<T>(held: Int32Array, start: () => T): T {
    while (Atomics.compareExchange(held, 0, 0, 1) !== 0)
      Atomics.wait(held, 0, 1);
    return thenRelease(held, start);
  }

  /**
   * Run `start` like {@link exclusively}, but let the loop of this thread run on
   * while another thread holds the lock. A command can hold it for two minutes,
   * and the loop of a launcher must hear a Ctrl+C meanwhile.
   *
   * A free lock is taken, and `start` run, before the call returns.
   *
   * @param held The lock.
   * @param start A synchronous start.
   * @returns What `start` returned, or a rejection with what it threw.
   * @evidence contracts/common.md#principled-implementation The same exchange admits one thread; only the way to wait differs.
   * @evidence contracts/common.md#clear-and-simple-design Both ways to wait share the release.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The wait ends with the release itself, neither by a poll nor by a limit that starts beside the holder.
   * @evidence contracts/common.md#meaningful-documentation Native prose states who needs it, why, and what a free lock does.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller's start deals with the platform.
   * @evidence contracts/performance.md#efficient-algorithms A free lock costs one atomic exchange, and a taken one a wait of the engine.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is released when the start returns or throws, and the wait keeps no process alive.
   */
  export async function whenFree<T>(
    held: Int32Array,
    start: () => T,
  ): Promise<T> {
    while (Atomics.compareExchange(held, 0, 0, 1) !== 0) {
      const waiting = Atomics.waitAsync(held, 0, 1);
      if (waiting.async) await waiting.value;
    }
    return thenRelease(held, start);
  }

  /**
   * Run `start` with the lock taken and release it. Every waiting thread wakes:
   * one that waits by {@link whenFree} may be blocked, and it would keep a single
   * wake from the others.
   */
  function thenRelease<T>(held: Int32Array, start: () => T): T {
    try {
      return start();
    } finally {
      Atomics.store(held, 0, 0);
      Atomics.notify(held, 0);
    }
  }

  /**
   * Make the start of a host wait for the starts of other threads.
   *
   * @param held The lock of the threads that start hosts.
   * @param start The start operation, `spawn` of Node by default.
   * @returns The same operation, run {@link exclusively}.
   * @evidence contracts/common.md#principled-implementation Only the start itself is excluded; the host then runs beside everything else.
   * @evidence contracts/common.md#clear-and-simple-design The operation keeps its type, so a client takes it in place of spawn.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The result is the child the operation returned.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the result are stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Node's own start operation deals with the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Waiting belongs to exclusively.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The lock is released by exclusively.
   */
  export function alone(
    held: Int32Array,
    start: StartHostProcess = spawn,
  ): StartHostProcess {
    return (binary, args, options) =>
      exclusively(held, () => start(binary, args, options));
  }
}
