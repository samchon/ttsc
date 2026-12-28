/**
 * Termination signal listeners a process holds to clean up before it ends,
 * which a synchronous wait sets aside until the event loop turns again.
 *
 * A listener runs only when the event loop turns. A process blocked in a
 * synchronous wait for another process, such as a runtime build admission or a
 * plugin build lock, would keep a received signal until the wait ends, up to
 * the wait's budget of minutes, and so ignore Ctrl-C for that long. Every such
 * wait goes through this namespace, which removes the listeners held here, so a
 * termination signal takes its default action and ends the process at once, as
 * it ends a process that never listened. What a run leaves that way is an
 * abandoned run's, which the next run sweeps. Listeners other code installed
 * are never touched, so a host program's own handling is unchanged.
 *
 * The held listeners come back when the event loop turns, not when the wait
 * returns: until then they could not run anyway, and Node discards a signal it
 * caught but had not dispatched when the last listener of that signal is
 * removed. Restoring them between the polls of a wait would open a window in
 * which a signal is caught and then dropped by the next poll.
 *
 * A synchronous wait for a child process is the exception, and brings them back
 * before the child starts (`whileChildRuns`). A terminal interrupt reaches the
 * child in the same process group, so that wait ends at once and the listeners
 * then run their cleanup: a launcher stops its detached workers and removes its
 * run instead of leaving them. Such a child often follows a wait in the same
 * stretch, as a compile follows the runtime build admission.
 *
 * Setting the listeners aside costs one signal, and only by Node's own rule.
 * Node hands a caught signal to its listeners when the event loop turns. Before
 * that, no API reports it. When the last listener of a signal goes, Node closes
 * that signal's handle (`stopListeningIfSignal` in
 * `lib/internal/process/signal.js`), and libuv skips the message it had queued
 * for the closed handle (`uv__signal_event` on POSIX, `uv__process_signal_req`
 * on Windows). So a signal that arrives while synchronous work runs with the
 * listeners installed is discarded when a later wait in the same stretch sets
 * them aside. A child that signal interrupted has still ended, and the next
 * signal ends the waiting process at once.
 *
 * @evidence contracts/common.md#principled-implementation Only a process blocked on another process gives up its listeners, and only until its event loop can run them again or a child it waits for can be interrupted with it; the default action is the operating system's own way to end a process that cannot run a handler.
 * @evidence contracts/common.md#clear-and-simple-design Hold a listener. Run a blocking callback, wait on a shared cell or sleep without the held listeners. Run a child wait with them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No signal is emulated or polled; a listener installed by anyone else stays, and every held listener returns on the next turn of the event loop or before a child wait, whichever comes first.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why a blocked listener cannot run, why restoration waits for the event loop, why a child wait restores earlier, what ending at once leaves and who collects it.
 * @evidence contracts/portability.md#os-neutral-implementation process.on and removeListener restore each platform's default action through Node's own signal handling, Windows console control events included.
 * @evidence contracts/performance.md#efficient-algorithms One removal per held listener when a synchronous stretch first blocks, and one addition per held listener when the event loop turns or a child wait begins; further waits in the same stretch cost one comparison.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Listener bookkeeping computes nothing reusable.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each hold is released by the function it returns; the set holds one entry per held listener and at most one unreferenced restoration is pending.
 */
export namespace HeldTerminationSignals {
  /**
   * Listen to `signal` with `listener` until the returned function is called. A
   * hold taken while a blocked stretch has the listeners set aside starts
   * listening when they come back.
   *
   * @param signal The termination signal to hold.
   * @param listener Called when the signal arrives while nothing blocks.
   * @returns Stop listening; later calls do nothing.
   * @evidence contracts/common.md#principled-implementation The listener is installed on the process as before, unless the held listeners are set aside, and recorded so a blocking wait can set exactly it aside.
   * @evidence contracts/common.md#clear-and-simple-design One call installs, one returned call removes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releasing twice removes nothing a second time, and never another holder's listener.
   * @evidence contracts/common.md#meaningful-documentation The parameters, the set-aside case and the release are described.
   * @evidence contracts/portability.md#os-neutral-implementation Node's process.on installs the platform's own handling of the signal.
   * @evidence contracts/performance.md#efficient-algorithms One set insertion and at most one listener installation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A hold computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned function frees both the listener and its entry.
   */
  export function hold(
    signal: NodeJS.Signals,
    listener: () => void,
  ): () => void {
    const entry = { signal, listener };
    HELD.add(entry);
    if (restoration === undefined) process.on(signal, listener);
    return () => {
      if (HELD.delete(entry) && restoration === undefined)
        process.removeListener(signal, listener);
    };
  }

  /**
   * Run `block`, which blocks the event loop, with every held listener set
   * aside until the event loop turns again, so a termination signal ends the
   * process instead of waiting for the loop.
   *
   * @param block The blocking work.
   * @returns What `block` returned.
   * @evidence contracts/common.md#principled-implementation A listener cannot run before the loop turns, so setting it aside until then loses nothing it could have done, and the default action ends the process.
   * @evidence contracts/common.md#clear-and-simple-design The blocking work is the callback; the listeners are set aside before it runs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only held listeners are removed; they come back on the loop's next turn even when the work throws, and one released meanwhile does not.
   * @evidence contracts/common.md#meaningful-documentation The summary states what a signal does during and after the work.
   * @evidence contracts/portability.md#os-neutral-implementation Removing a signal's last listener returns it to the platform's default action through Node, on POSIX and for Windows console control events.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the held listeners when the stretch first blocks, constant afterwards.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Setting listeners aside computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One unreferenced immediate restores the listeners and keeps no process alive.
   */
  export function whileBlocked<T>(block: () => T): T {
    setAside();
    return block();
  }

  /**
   * `Atomics.wait` with the held listeners set aside, for a synchronous wait on
   * another thread or process.
   *
   * @param cell The shared cell to wait on.
   * @param index The cell's index.
   * @param value The value the wait sleeps while the cell holds.
   * @param timeout The most milliseconds to sleep; unbounded when omitted.
   * @returns What `Atomics.wait` returned.
   * @evidence contracts/common.md#principled-implementation The same wait runs; only the held listeners are set aside for it.
   * @evidence contracts/common.md#clear-and-simple-design The parameters are Atomics.wait's own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The wait is not shortened or polled; its result is returned unchanged.
   * @evidence contracts/common.md#meaningful-documentation The parameters and the result are described.
   * @evidence contracts/portability.md#os-neutral-implementation Atomics.wait and Node's signal handling behave alike on every platform.
   * @evidence contracts/performance.md#efficient-algorithms The thread sleeps rather than spins.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each wait observes the cell anew.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing outlives the wait but the one pending restoration.
   */
  export function wait(
    cell: Int32Array,
    index: number,
    value: number,
    timeout?: number,
  ): "ok" | "not-equal" | "timed-out" {
    return whileBlocked(() => Atomics.wait(cell, index, value, timeout));
  }

  /**
   * Block this thread for a time, with the held listeners set aside.
   *
   * @param milliseconds How long to sleep.
   * @evidence contracts/common.md#principled-implementation Nobody else has the cell, so only the time ends the wait.
   * @evidence contracts/common.md#clear-and-simple-design A caller that can be woken earlier uses {@link wait} with a cell of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The thread sleeps in the system and asks no clock in a loop.
   * @evidence contracts/common.md#meaningful-documentation The summary states what is blocked and what a signal does meanwhile.
   * @evidence contracts/portability.md#os-neutral-implementation Atomics.wait sleeps on every platform, and a coarser system timer only lengthens the pause.
   * @evidence contracts/performance.md#efficient-algorithms One wait.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every pause passes its own time.
   * @evidence contracts/performance.md#bound-retention-and-release-resources All pauses of a thread share one cell of four bytes.
   */
  export function sleep(milliseconds: number): void {
    wait(NEVER_WOKEN, 0, 0, milliseconds);
  }

  /**
   * Run `child`, a synchronous wait for a child process, with the held
   * listeners installed: any a wait earlier in this synchronous stretch set
   * aside come back before it starts.
   *
   * @param child The child process wait.
   * @returns What `child` returned.
   * @evidence contracts/common.md#principled-implementation A terminal interrupt ends the child and with it the wait, so the listeners run their cleanup on the next turn instead of the process ending without it.
   * @evidence contracts/common.md#clear-and-simple-design The child wait is the callback; the listeners are restored before it runs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only held listeners set aside by this namespace come back, each once, and the pending restoration is cancelled so none is installed twice.
   * @evidence contracts/common.md#meaningful-documentation The summary states when listeners come back and why.
   * @evidence contracts/portability.md#os-neutral-implementation process.on reinstalls Node's handling on POSIX and for Windows console control events.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the held listeners when they were set aside, one comparison otherwise.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Restoring listeners computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The pending immediate is cleared, so nothing outlives the call.
   */
  export function whileChildRuns<T>(child: () => T): T {
    restore();
    return child();
  }
}

/** Remove the held listeners until the event loop turns again. */
function setAside(): void {
  if (restoration !== undefined || HELD.size === 0) return;
  for (const { signal, listener } of HELD)
    process.removeListener(signal, listener);
  restoration = setImmediate(restore);
  restoration.unref();
}

/** Return the held listeners a wait set aside, if any. */
function restore(): void {
  if (restoration === undefined) return;
  clearImmediate(restoration);
  restoration = undefined;
  for (const { signal, listener } of HELD) process.on(signal, listener);
}

/** The listeners currently held. */
const HELD = new Set<{ signal: NodeJS.Signals; listener: () => void }>();

/** The cell of every plain pause. Nothing writes or notifies it. */
const NEVER_WOKEN = new Int32Array(new SharedArrayBuffer(4));

/** The pending return of the held listeners while they are set aside. */
let restoration: NodeJS.Immediate | undefined;
