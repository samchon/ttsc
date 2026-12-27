import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * The child Node returns for a host the system refused to start.
 *
 * It has no process id. Node tells the error in the next tick and sets the
 * negative error number as the exit code, and `close` follows. A child refused
 * for want of file descriptors has no streams either.
 *
 * An `error` nobody hears ends a real process. This child notes it instead, so
 * a case can report it.
 */
export class RefusedHostProcess extends EventEmitter {
  public readonly pid = undefined;
  public readonly stdin: PassThrough | undefined;
  public readonly stdout: PassThrough | undefined;
  public readonly stderr: PassThrough | undefined;
  public exitCode: number | null = null;
  public readonly signalCode = null;

  /** Whether the error of the refusal had no listener. */
  public unheard = false;

  /** Signals the client sent. */
  public readonly signals: unknown[] = [];

  public constructor(error: Error & { errno: number }, piped: boolean) {
    super();
    if (piped) {
      this.stdin = new PassThrough();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
    }
    process.nextTick(() => {
      this.exitCode = error.errno;
      this.stdin?.destroy();
      if (this.listenerCount("error") === 0) this.unheard = true;
      else this.emit("error", error);
      this.stdout?.destroy();
      this.stderr?.destroy();
      this.emit("close", this.exitCode, null);
    });
  }

  public kill(signal: unknown = "SIGTERM"): boolean {
    this.signals.push(signal);
    return true;
  }

  public ref(): void {}

  public unref(): void {}

  /** This child under the type of the start function. */
  public get child(): ChildProcess {
    return this as unknown as ChildProcess;
  }
}
