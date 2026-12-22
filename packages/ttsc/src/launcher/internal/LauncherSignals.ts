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
 * @evidence contracts/common.md#principled-implementation A terminal delivers SIGINT to the whole process group, while a supervisor sends the other signals to one pid, so only those are forwarded.
 * @evidence contracts/common.md#clear-and-simple-design One object owns the listeners, the first signal and the child it forwards to.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The launcher ends by the signal itself, not by a status that imitates one, unless the platform cannot send it.
 * @evidence contracts/common.md#meaningful-documentation States why the launcher listens, what it forwards and how it ends.
 * @evidence contracts/portability.md#os-neutral-implementation Windows has no SIGHUP, and Node emulates only SIGINT and SIGBREAK there as signals a process can listen to.
 * @evidence contracts/performance.md#efficient-algorithms Two or three listeners per run.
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
        ? ["SIGINT", "SIGBREAK"]
        : ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const signal of signals)
      this.releases.push(
        system.hold(signal, () => {
          this.received ??= signal;
          if (signal !== "SIGINT") this.deliver(signal);
        }),
      );
  }

  /** Forward the signals only the launcher receives to the running program. */
  public forwardTo(child: LauncherSignals.ForwardTarget): void {
    this.child = child;
    if (this.received !== undefined && this.received !== "SIGINT") {
      this.deliver(this.received);
    }
  }

  /** Re-raise the signal received so far, if any. */
  public raiseReceived(): void {
    if (this.received !== undefined) this.raise(this.received);
  }

  /** End the launcher with `signal`, as the program it ran ended. */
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

  /** Stop listening, restoring each signal's default action. */
  public dispose(): void {
    for (const release of this.releases.splice(0)) release();
  }

  private deliver(signal: NodeJS.Signals): void {
    const child = this.child;
    if (
      child !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill(signal);
    }
  }
}

export namespace LauncherSignals {
  /** The part of a spawned child the signal forwarding needs. */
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

    /** The child's exit code, or `null` while it runs or after a signal. */
    exitCode: number | null;

    /** The signal that ended the child, or `null` while it runs. */
    signalCode: string | null;
  }
}
