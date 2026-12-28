import fs from "node:fs";
import { isMainThread } from "node:worker_threads";

/**
 * The removal of directories that belong to the whole process, such as a probe
 * directory named by `ProcessIdentity.name`.
 *
 * Every thread of a process uses the same directory, and a worker thread runs
 * the `exit` listeners of its own `process` when the thread ends. Only the main
 * thread therefore removes (samchon/ttsc#3932). A directory that no main thread
 * registered, or that a killed process left, stays until a later process sweeps
 * it (`sweepAbandonedWatchProbes`).
 *
 * @evidence contracts/common.md#principled-implementation The end of the main thread is the end of the process, so no thread can still use a directory that is removed there.
 * @evidence contracts/common.md#clear-and-simple-design One owner decides which thread removes and when. Naming and sweeping stay with the owner of each directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A worker registers nothing, instead of guessing whether another thread still needs the directory.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a worker must not remove and what remains for the sweep.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports the thread and the exit on every system, and `node:fs` removes the directory.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups two operations; {@link open} states the cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace groups two operations; {@link open} states what is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One entry per directory and one exit listener stay for the life of the process.
 */
export namespace ExitRemoval {
  /**
   * The thread that registers, and its exit.
   *
   * @evidence contracts/common.md#principled-implementation The two facts that decide a removal are named: whether this thread ends the process, and when it ends.
   * @evidence contracts/common.md#clear-and-simple-design The registry takes both from one value, so neither is read from the process inside it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production supplies the real thread and exit through the same shape; there is no switch for tests.
   * @evidence contracts/common.md#meaningful-documentation The prose and the member comments state what each fact means for the process.
   * @evidence contracts/portability.md#os-neutral-implementation Neither member names a platform or a signal of one.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The shape has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The shape shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The shape retains nothing; {@link open} states what stays registered.
   */
  export interface IHost {
    /** Whether the end of this thread is the end of the process. */
    main: boolean;

    /**
     * Hear the exit once.
     *
     * @evidence contracts/common.md#principled-implementation The listener runs at the exit itself, after which no code of the process uses a directory.
     * @evidence contracts/common.md#clear-and-simple-design One listener is handed over, and the registry decides what it does.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts No removal is timed or guessed before the exit.
     * @evidence contracts/common.md#meaningful-documentation The comment states that the listener is called once.
     * @evidence contracts/portability.md#os-neutral-implementation Node reports the exit of a process on every system.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration shares no work.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains nothing; the host keeps the listener until its exit.
     */
    onExit: (listener: () => void) => void;
  }

  /**
   * A registry for one host. Its function registers a directory, and doing so
   * again changes nothing. All directories share one exit listener, since Node
   * warns of a leak when a process collects many.
   *
   * @evidence contracts/common.md#principled-implementation The registry is keyed by directory, and the first registration adds the listener that visits all of them.
   * @evidence contracts/common.md#clear-and-simple-design The host is the only input, so a caller cannot forget the test for the main thread.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A removal that fails ends neither the other removals nor the exit of the process.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a repeated registration does and why one listener serves all.
   * @evidence contracts/portability.md#os-neutral-implementation The host supplies the exit, and no platform is named.
   * @evidence contracts/performance.md#efficient-algorithms A registration costs one map entry. The exit visits each directory once.
   * @evidence contracts/performance.md#reuse-equivalent-work One listener serves every directory of the process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Entries stay until the exit, one per distinct directory. Removal is best effort, and a sweep takes what is left.
   */
  export function open(
    host: IHost,
  ): (directory: string, remove?: (directory: string) => void) => void {
    const removals = new Map<string, (directory: string) => void>();
    return (directory, remove = removeTree) => {
      if (!host.main) return;
      if (removals.size === 0)
        host.onExit(() => {
          for (const [owned, removeOwned] of removals)
            try {
              removeOwned(owned);
            } catch {
              // A later process sweeps the directory.
            }
        });
      removals.set(directory, remove);
    };
  }

  /**
   * Remove a directory of this process when the process exits. `remove`
   * replaces the removal of the whole tree.
   */
  export const register = open({
    main: isMainThread,
    onExit: (listener) => void process.once("exit", listener),
  });

  function removeTree(directory: string): void {
    fs.rmSync(directory, { force: true, recursive: true });
  }
}
