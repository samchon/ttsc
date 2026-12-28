import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/**
 * A resident host that lives in this process.
 *
 * The clients of a resident host receive the function that starts it. A case
 * passes {@link starter} instead of Node's `spawn` and writes the host's side of
 * the protocol as functions. Requests, replies and the end of the host arrive
 * in later turns of the event loop and in the order Node gives them: `exit`,
 * the end of both outputs, then `close`.
 */
export class AuthoredHostProcess extends EventEmitter {
  /** Unique per started host, as a process id is. */
  public readonly pid: number = ++started;
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public readonly stdin: Writable;
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;

  /** Whether the client lets this host keep its event loop alive. */
  public held = true;

  /** Signals the client sent. */
  public readonly signals: NodeJS.Signals[] = [];

  public constructor(
    private readonly program: AuthoredHostProcess.IProgram,
    public readonly command: AuthoredHostProcess.ICommand,
  ) {
    super();
    // Keeps the bytes of a character that two writes share.
    const decoder = new StringDecoder("utf8");
    let text = "";
    const ended = (): void => {
      if (this.program.deaf !== true) this.exit(0);
    };
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        const refusal = this.program.refuse?.();
        if (refusal !== undefined) {
          done(refusal);
          return;
        }
        text += decoder.write(chunk);
        const lines = text.split("\n");
        text = lines.pop()!;
        setImmediate(() => {
          for (const line of lines)
            if (this.running) this.program.line?.(line, this);
        });
        done();
      },
      final: (done) => {
        setImmediate(ended);
        done();
      },
      destroy: (error, done) => {
        setImmediate(ended);
        done(error);
      },
    });
  }

  /** A stand-in for `spawn`, which collects every host it starts. */
  public static starter(program: AuthoredHostProcess.IProgram): {
    hosts: AuthoredHostProcess[];
    start(
      binary: string,
      args: readonly string[],
      options: SpawnOptions,
    ): ChildProcess;
  } {
    const hosts: AuthoredHostProcess[] = [];
    return {
      hosts,
      start: (binary, args, options) => {
        const host = new AuthoredHostProcess(program, {
          args,
          binary,
          options,
        });
        hosts.push(host);
        return host as unknown as ChildProcess;
      },
    };
  }

  /** Whether the host has not ended. */
  public get running(): boolean {
    return this.exitCode === null && this.signalCode === null;
  }

  /** End the host by a status of its own or by a signal. */
  public exit(end: number | NodeJS.Signals): void {
    if (!this.running) return;
    if (typeof end === "number") this.exitCode = end;
    else this.signalCode = end;
    setImmediate(() => {
      this.emit("exit", this.exitCode, this.signalCode);
      let open = 2;
      for (const stream of [this.stdout, this.stderr]) {
        const closed = (): void => {
          if (--open === 0) this.emit("close", this.exitCode, this.signalCode);
        };
        if (stream.closed) closed();
        else {
          stream.once("close", closed);
          stream.end();
          if (stream.readableFlowing === null) stream.resume();
        }
      }
    });
  }

  /** Deliver a signal, which ends a host that does not ignore it. */
  public kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    if (this.program.ignores?.includes(signal) !== true) this.exit(signal);
    return true;
  }

  public ref(): void {
    this.held = true;
  }

  public unref(): void {
    this.held = false;
  }
}

export namespace AuthoredHostProcess {
  /** The host's side of the protocol. */
  export interface IProgram {
    /** Whether the host ignores the end of its input. */
    deaf?: boolean;

    /** Signals that do not end the host. */
    ignores?: readonly NodeJS.Signals[];

    /** Handle one request line. */
    line?(line: string, host: AuthoredHostProcess): void;

    /** Refuse one write: throw at once, or return what its callback gets. */
    refuse?(): Error | undefined;
  }

  /** What the client asked to start. */
  export interface ICommand {
    args: readonly string[];
    binary: string;
    options: SpawnOptions;
  }
}

let started = 0;
