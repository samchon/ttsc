import type { ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";

/**
 * The child of a resident host, also when the system refused to start it.
 *
 * `spawn` answers a refusal with a child and tells the error in a later turn.
 * Such a child has no process id. When the system had no file descriptor left
 * (`EMFILE`, `ENFILE`), its streams are `undefined` as well, against Node's
 * types.
 *
 * @evidence contracts/common.md#principled-implementation Node sets the process id only of a child that started, so its absence is the refusal itself.
 * @evidence contracts/common.md#clear-and-simple-design Every client of a resident host takes its streams and sends its signals here.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The client still receives the system's own error from the child.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a refused child lacks.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports a refusal in the same way on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each operation reads a few fields of one child.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The operations compute nothing reusable.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One timer per stopped child, which its exit clears.
 */
export namespace HostProcessChild {
  /**
   * The input and output of a child, or open stand-ins for those it lacks.
   *
   * A stand-in takes every write and never answers or ends. A request to a
   * refused child therefore waits for the child's error, as a request to any
   * other failed host does.
   *
   * @param child The child.
   * @returns Its input and output.
   * @evidence contracts/common.md#principled-implementation A stand-in reports nothing by itself, so the child's error stays the first and only cause.
   * @evidence contracts/common.md#clear-and-simple-design A client has one path for a refused and for a started child.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The stand-in produces no reply and no error of its own.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a stand-in does and why.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Streams in memory behave the same on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two fields are read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every child has streams of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A stand-in keeps no written text and holds no system resource.
   */
  export function pipes(child: ChildProcess): {
    stdin: Writable;
    stdout: Readable;
  } {
    return {
      stdin:
        child.stdin ??
        new Writable({ write: (_chunk, _encoding, done) => done() }),
      stdout: child.stdout ?? new Readable({ read: () => undefined }),
    };
  }

  /**
   * Send a signal to a child that runs.
   *
   * A refused child must not be signalled. Node passes the unset process id of
   * its handle to the system, and `kill` with id 0 ends the caller's own
   * process group.
   *
   * @param child The child.
   * @param signal The signal.
   * @evidence contracts/common.md#principled-implementation Only a child with an id and without an end can receive a signal.
   * @evidence contracts/common.md#clear-and-simple-design One guard serves the cooperative and the forced signal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed signal claims no end; the caller still waits for the child's own events.
   * @evidence contracts/common.md#meaningful-documentation The prose states the effect of an unset process id.
   * @evidence contracts/portability.md#os-neutral-implementation Node delivers the signal in the way of the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One guard and one signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function signal(child: ChildProcess, signal: NodeJS.Signals): void {
    if (!running(child)) return;
    try {
      child.kill(signal);
    } catch {
      // The child ended between the guard and the signal.
    }
  }

  /**
   * Ask a running child to end, and force it after a grace period.
   *
   * @param child The child.
   * @param grace Milliseconds until the forced signal.
   * @evidence contracts/common.md#principled-implementation The forced signal is sent only when the child still runs.
   * @evidence contracts/common.md#clear-and-simple-design Both clients that end a host by signal share the sequence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The function proves no end, and says so by returning nothing.
   * @evidence contracts/common.md#meaningful-documentation The two steps and the period are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Node delivers both signals in the way of the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two guards and at most two signals.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The timer keeps no process alive, and the child's exit clears it.
   */
  export function stop(child: ChildProcess, grace: number): void {
    signal(child, "SIGTERM");
    if (!running(child)) return;
    const force = setTimeout(() => signal(child, "SIGKILL"), grace);
    force.unref();
    child.once("exit", () => clearTimeout(force));
  }

  function running(child: ChildProcess): boolean {
    return (
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    );
  }
}
