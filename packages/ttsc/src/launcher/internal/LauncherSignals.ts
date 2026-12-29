import type { LauncherSystem } from "./LauncherSystem";

/**
 * The launcher's hold on the termination signals for the life of one run.
 *
 * Listening at all is what keeps an unhandled `SIGINT` or `SIGTERM` from
 * killing the launcher mid-way, before `finally` blocks remove what it wrote. A
 * signal is recorded, forwarded to the program when one is running and the
 * signal is one only the launcher received, and re-raised on the launcher once
 * everything is cleaned up, with the listeners removed so the default action
 * ends the process with that signal.
 *
 * WARNING (samchon/ttsc#2723): Windows forwards none. Closing the console
 * (`SIGHUP`) and Ctrl+Break (`SIGBREAK`) reach every process of the console,
 * and Node throws when it is asked to send either there.
 *
 * @evidence contracts/common.md#principled-implementation A terminal delivers SIGINT to the whole process group, while a supervisor sends the other signals to one pid, so only those are forwarded.
 * @evidence contracts/common.md#clear-and-simple-design One object owns the listeners, the first signal and the child it forwards to.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The launcher ends by the signal itself, not by a status that imitates one, unless the platform cannot send it.
 * @evidence contracts/common.md#meaningful-documentation States why the launcher listens, what it forwards and how it ends.
 * @evidence contracts/portability.md#os-neutral-implementation Windows delivers no SIGTERM, and Node reports its console events as SIGINT, SIGBREAK and SIGHUP, each of which the program receives itself.
 * @evidence contracts/performance.md#efficient-algorithms Three listeners per run.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each run holds its own signals.
 * @evidence contracts/performance.md#bound-retention-and-release-resources `dispose` removes every listener, and `raise` calls it first.
 */
export class LauncherSignals {
  /** The first termination signal received, if any. */
  public received: NodeJS.Signals | undefined;

  private child: LauncherSignals.ForwardTarget | undefined;
  private readonly releases: (() => void)[] = [];

  /**
   * Start holding every termination signal of this platform. A synchronous wait
   * for another process sets the hold aside until the event loop turns again
   * (HeldTerminationSignals), so a signal then ends the launcher at once.
   *
   * @param system The operating system to ask.
   */
  public constructor(private readonly system: LauncherSystem) {
    const signals: readonly NodeJS.Signals[] =
      system.platform === "win32"
        ? ["SIGINT", "SIGBREAK", "SIGHUP"]
        : ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const signal of signals)
      this.releases.push(
        system.hold(signal, () => {
          this.received ??= signal;
          this.deliver(signal);
        }),
      );
  }

  /**
   * Forward the signals only the launcher receives to the running program.
   *
   * @param child The program that runs from now on.
   * @evidence contracts/common.md#principled-implementation A signal received before the program started is delivered at once, since no later event would bring it.
   * @evidence contracts/common.md#clear-and-simple-design The program is remembered once; every later signal takes the same delivery.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An interrupt is left to the terminal, which already sent it to the program.
   * @evidence contracts/common.md#meaningful-documentation The summary states which signals are forwarded.
   * @evidence contracts/portability.md#os-neutral-implementation Every signal the launcher hears on Windows is a console event, which the program received too, so none is sent there.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment and at most one signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect and is not shared.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One child is held for the life of the run.
   */
  public forwardTo(child: LauncherSignals.ForwardTarget): void {
    this.child = child;
    if (this.received !== undefined) this.deliver(this.received);
  }

  /**
   * Re-raise the signal received so far, if any.
   *
   * @evidence contracts/common.md#principled-implementation The first signal decides how the launcher ends, as it would have without the listener.
   * @evidence contracts/common.md#clear-and-simple-design One condition before {@link raise}.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A run no signal reached goes on to its own exit status.
   * @evidence contracts/common.md#meaningful-documentation The summary states both cases.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation {@link raise} owns the platform's limits.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect and is not shared.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources {@link raise} releases the listeners.
   */
  public raiseReceived(): void {
    if (this.received !== undefined) this.raise(this.received);
  }

  /**
   * End the launcher with `signal`, as the program it ran ended.
   *
   * @param signal The signal to end by.
   * @evidence contracts/common.md#principled-implementation The listeners go first, so the signal's default action ends the process and its parent reads that signal.
   * @evidence contracts/common.md#clear-and-simple-design Release, send, and one status for a signal that cannot be sent.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A status stands for the signal only where the platform refuses to send it.
   * @evidence contracts/common.md#meaningful-documentation The summary states how the launcher ends.
   * @evidence contracts/portability.md#os-neutral-implementation Windows cannot send every signal a program can end with, and the refusal still ends the run as a failure.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect and is not shared.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every listener is released before the signal is sent.
   */
  public raise(signal: NodeJS.Signals): void {
    this.dispose();
    try {
      this.system.kill(process.pid, signal);
    } catch {
      // A signal this platform cannot send to itself (Windows emulates only a
      // few) still has to end the run as a failure.
      this.system.exit(1);
    }
  }

  /**
   * Stop listening, restoring each signal's default action.
   *
   * @evidence contracts/common.md#principled-implementation Node restores the default action once the last listener of a signal is gone.
   * @evidence contracts/common.md#clear-and-simple-design Every hold is released by the function that opened it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only this run's listeners are removed.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The held signals were chosen for the platform when they were opened.
   * @evidence contracts/performance.md#efficient-algorithms One call per held signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A second call finds nothing to release.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The list is emptied as it is released.
   */
  public dispose(): void {
    for (const release of this.releases.splice(0)) release();
  }

  /** Send the program a signal that only the launcher received. */
  private deliver(signal: NodeJS.Signals): void {
    const child = this.child;
    if (
      signal !== "SIGINT" &&
      this.system.platform !== "win32" &&
      child !== undefined &&
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill(signal);
    }
  }
}

export namespace LauncherSignals {
  /**
   * The part of a spawned child the signal forwarding needs.
   *
   * @evidence contracts/common.md#principled-implementation The process id tells whether the child started, and exit code and signal together whether it still runs, as Node documents them.
   * @evidence contracts/common.md#clear-and-simple-design The four members the forwarding reads or calls.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Node's own `ChildProcess` fits it unchanged.
   * @evidence contracts/common.md#meaningful-documentation Each member states when it is missing or `null`, or what it sends.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no process operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds nothing.
   */
  export interface ForwardTarget {
    /**
     * Send `signal` to the child.
     *
     * @evidenceExclude contracts/common.md#principled-implementation A signature; Node owns the delivery.
     * @evidence contracts/common.md#clear-and-simple-design The shape of `ChildProcess.kill`.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The result says whether the signal was sent.
     * @evidence contracts/common.md#meaningful-documentation States the receiver.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Node maps the signal on each host.
     * @evidenceExclude contracts/performance.md#efficient-algorithms A signature.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It holds nothing.
     */
    kill(signal: NodeJS.Signals): boolean;

    /**
     * The child's process id, or `undefined` when the system refused to start
     * it. Signalling such a child could reach the launcher's own process group
     * (samchon/ttsc#3599).
     */
    pid?: number;

    /** The child's exit code, or `null` while it runs or after a signal. */
    exitCode: number | null;

    /** The signal that ended the child, or `null` while it runs. */
    signalCode: string | null;
  }
}
