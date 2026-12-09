/**
 * Termination signal listeners a process holds to clean up before it ends,
 * which a synchronous wait sets aside while it blocks.
 *
 * A listener runs only when the event loop turns. A launcher blocked in a
 * synchronous wait for another process, such as a runtime build admission,
 * would keep a received signal until the wait ends, up to the wait's budget of
 * minutes, and so ignore Ctrl-C for that long. While such a wait blocks, the
 * listeners held here are removed, so a termination signal takes its default
 * action and ends the process at once, as it ends a process that never
 * listened. The run directory it leaves is an abandoned run's, which the next
 * run sweeps. Listeners other code installed are never touched, so a host
 * program's own handling is unchanged.
 *
 * @evidence contracts/common.md#principled-implementation Only a blocked process gives up its listeners, and only for the wait; the default action is the operating system's own way to end a process that cannot run a handler.
 * @evidence contracts/common.md#clear-and-simple-design Two operations: hold a listener, and run a blocking wait without the held ones.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No signal is emulated or polled; a listener installed by anyone else stays, and every held listener returns once the wait ends.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why a blocked listener cannot run, what ending at once leaves and who collects it.
 * @evidence contracts/portability.md#os-neutral-implementation process.on and removeListener restore each platform's default action through Node's own signal handling, Windows console control events included.
 * @evidence contracts/performance.md#efficient-algorithms One removal and one addition per held listener around a wait.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Listener bookkeeping computes nothing reusable.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each hold is released by the function it returns; the set holds one entry per held listener.
 */
export namespace HeldTerminationSignals {
  /**
   * Listen to `signal` with `listener` until the returned function is called.
   *
   * @param signal The termination signal to hold.
   * @param listener Called when the signal arrives while nothing blocks.
   * @returns Stop listening; later calls do nothing.
   * @evidence contracts/common.md#principled-implementation The listener is installed on the process as before, and recorded so a blocking wait can set exactly it aside.
   * @evidence contracts/common.md#clear-and-simple-design One call installs, one returned call removes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releasing twice removes nothing a second time, and never another holder's listener.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the release are described.
   * @evidence contracts/portability.md#os-neutral-implementation Node's process.on installs the platform's own handling of the signal.
   * @evidence contracts/performance.md#efficient-algorithms One set insertion and one listener installation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A hold computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned function frees both the listener and its entry.
   */
  export function hold(
    signal: NodeJS.Signals,
    listener: () => void,
  ): () => void {
    const entry = { signal, listener };
    HELD.add(entry);
    process.on(signal, listener);
    return () => {
      if (HELD.delete(entry)) process.removeListener(signal, listener);
    };
  }

  /**
   * Run `wait`, which blocks the event loop, with every held listener removed,
   * so a termination signal ends the process instead of waiting for the loop.
   *
   * @param wait The blocking wait.
   * @returns What `wait` returned.
   * @evidence contracts/common.md#principled-implementation A listener cannot run while the loop is blocked, so removing it for the wait loses nothing it could have done, and the default action ends the process.
   * @evidence contracts/common.md#clear-and-simple-design The wait is the callback; removal and restoration bracket it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only held listeners are removed, each is restored in finally even when the wait throws, and one released meanwhile is not restored.
   * @evidence contracts/common.md#meaningful-documentation The summary states what a signal does during the wait.
   * @evidence contracts/portability.md#os-neutral-implementation Removing a signal's last listener returns it to the platform's default action through Node, on POSIX and for Windows console control events.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the held listeners, once per wait.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A bracket computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A call-local copy of the held set is dropped when the wait ends.
   */
  export function whileBlocked<T>(wait: () => T): T {
    const set = [...HELD];
    for (const { signal, listener } of set)
      process.removeListener(signal, listener);
    try {
      return wait();
    } finally {
      for (const entry of set)
        if (HELD.has(entry)) process.on(entry.signal, entry.listener);
    }
  }
}

/** The listeners currently held. */
const HELD = new Set<{ signal: NodeJS.Signals; listener: () => void }>();
