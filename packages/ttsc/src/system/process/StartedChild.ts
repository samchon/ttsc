import type { ChildProcess } from "node:child_process";
import { Readable, Writable } from "node:stream";

/**
 * A child process, also when the system refused to start it.
 *
 * `spawn` tells some refusals by an `error` event of a child without a process
 * id and throws the others. A child that found no free file descriptor
 * (`EMFILE`, `ENFILE`) lacks its streams as well, against Node's types. Here
 * every refusal is an answer of {@link exited} and {@link ended}.
 *
 * The errors of the child and of its pipes are heard here, so none of them ends
 * this process. An owner that needs one listens as well.
 *
 * @evidence contracts/common.md#principled-implementation Node sets the process id only of a child that started, so its absence is the refusal itself, and both ends come from Node's own events.
 * @evidence contracts/common.md#clear-and-simple-design One owner of start, streams, signals, liveness and end. The protocol above the pipes belongs to the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The error of a refusal stays the system's own, and no signal or limit is taken for an end.
 * @evidence contracts/common.md#meaningful-documentation The prose states the two forms of a refusal, what such a child lacks and who hears its errors.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports refusals, signals and ends in the same way on every system.
 * @evidence contracts/performance.md#efficient-algorithms Constant work per child and per call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every child is a process of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The object holds one child with its listeners. The caller ends or abandons it.
 */
export class StartedChild {
  /**
   * The child, for its other pipes, messages and tracing. Undefined when
   * `spawn` threw.
   */
  public readonly process: ChildProcess | undefined;

  /**
   * The child's input, or an open stand-in that takes every write. A stand-in
   * reports nothing, so the refusal stays the only cause.
   */
  public readonly stdin: Writable;

  /** The child's output, or an open stand-in that never answers or ends. */
  public readonly stdout: Readable;

  /** The child's error output, or a stand-in as for {@link stdout}. */
  public readonly stderr: Readable;

  /**
   * When the process has ended or was refused. Its pipes may still hold output,
   * and a descendant can keep them open. Never rejects.
   */
  public readonly exited: Promise<StartedChild.End>;

  /**
   * When the pipes have closed as well. A descendant that keeps one delays this
   * without end, so a waiter needs a limit of its own and then calls
   * {@link abandon}. Never rejects.
   */
  public readonly ended: Promise<StartedChild.End>;

  private refusal: Error | undefined;
  private holders = 0;
  private abandoned = false;

  private constructor(
    child: ChildProcess | undefined,
    refusal: Error | undefined,
    private readonly background: boolean,
  ) {
    this.process = child;
    this.refusal = refusal;
    this.stdin =
      child?.stdin ??
      new Writable({ write: (_chunk, _encoding, done) => done() });
    this.stdout = child?.stdout ?? silentOutput();
    this.stderr = child?.stderr ?? silentOutput();
    for (const stream of [this.stdin, this.stdout, this.stderr])
      stream.on("error", ignore);

    let exit!: (end: StartedChild.End) => void;
    let end!: (end: StartedChild.End) => void;
    this.exited = new Promise((resolve) => (exit = resolve));
    this.ended = new Promise((resolve) => (end = resolve));
    const refuse = (error: Error): void => {
      this.refusal = error;
      exit({ kind: "refused", error });
      end({ kind: "refused", error });
    };
    if (child === undefined) {
      refuse(refusal!);
      return;
    }
    let first: Error | undefined;
    const closed = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): StartedChild.End => ({
      kind: "closed",
      code,
      signal,
      ...(first === undefined ? {} : { error: first }),
    });
    child.on("error", (error) => {
      first ??= error;
      if (child.pid === undefined) refuse(error);
    });
    child.on("exit", (code, signal) => exit(closed(code, signal)));
    child.on("close", (code, signal) => {
      exit(closed(code, signal));
      end(closed(code, signal));
    });
    if (background) this.reference(false);
  }

  /**
   * Start a child.
   *
   * @param create Calls `spawn` or a function around it.
   * @param background Whether the child lets this process end while nobody
   *   holds it.
   * @returns The child, or the refusal in the same form. A wrong argument of
   *   `spawn` is an error of the caller and is thrown.
   * @evidence contracts/common.md#principled-implementation Only an error with the number and the call of a failed `spawn` is a refusal of the system.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies the call, so options, tracing and locks stay with it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every other thrown error leaves unchanged.
   * @evidence contracts/common.md#meaningful-documentation The parameters, the result and the thrown case are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Which refusals Node throws differs by their code and not by the caller.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One start.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every start creates its own process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Node releases what it opened for a refused start.
   */
  public static start(
    create: () => ChildProcess,
    background: boolean = false,
  ): StartedChild {
    let child: ChildProcess;
    try {
      child = create();
    } catch (error) {
      if (!isRefusal(error)) throw error;
      return new StartedChild(undefined, error, background);
    }
    return new StartedChild(child, undefined, background);
  }

  /** The process id, or undefined for a refused child. */
  public get pid(): number | undefined {
    return this.process?.pid;
  }

  /** Whether the system refused to start the child. Known at once. */
  public get refused(): boolean {
    return this.pid === undefined;
  }

  /**
   * Whether the refusal came from a lack of resources, so that a later start
   * may succeed. Known when {@link exited} has settled.
   */
  public get shortage(): boolean {
    return StartedChild.isShortage(this.refusal);
  }

  /** Whether the child started and its end is not known yet. */
  public get running(): boolean {
    const child = this.process;
    return (
      child?.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    );
  }

  /**
   * Send a signal to the child while it runs.
   *
   * A refused child gets none. Node would pass the unset process id of its
   * handle to the system, and `kill` with id 0 ends the caller's own process
   * group (samchon/ttsc#3599).
   *
   * @evidence contracts/common.md#principled-implementation Only a child with an id and without an end can receive a signal.
   * @evidence contracts/common.md#clear-and-simple-design One guard serves the cooperative and the forced signal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A signal that failed claims no end. The child's own events still decide.
   * @evidence contracts/common.md#meaningful-documentation The prose states the effect of an unset process id.
   * @evidence contracts/portability.md#os-neutral-implementation Node delivers the signal in the way of the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One guard and one signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  public signal(signal: NodeJS.Signals): void {
    if (!this.running) return;
    try {
      this.process!.kill(signal);
    } catch {
      // The system does not have this signal. The child goes on.
    }
  }

  /**
   * Ask the child to end, and force it after a grace period.
   *
   * @param graceMs Milliseconds until the forced signal.
   * @evidence contracts/common.md#principled-implementation The forced signal is sent only when the child still runs.
   * @evidence contracts/common.md#clear-and-simple-design Every owner that ends a child by signals shares the sequence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The method proves no end, and says so by returning nothing.
   * @evidence contracts/common.md#meaningful-documentation The two steps and the period are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Node delivers both signals in the way of the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms At most two signals.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The timer keeps no process alive, and the end of the child clears it.
   */
  public stop(graceMs: number): void {
    this.signal("SIGTERM");
    if (!this.running) return;
    const force = setTimeout(() => this.signal("SIGKILL"), graceMs);
    force.unref();
    this.process!.once("exit", () => clearTimeout(force));
  }

  /**
   * Keep this process alive for a background child until the returned function
   * is called. Several holders count, so one that leaves releases nothing that
   * another one still needs.
   *
   * @returns Leaves. A second call does nothing.
   * @evidence contracts/common.md#principled-implementation The first holder references the child with its pipes and its message channel, and the last one releases all of them.
   * @evidence contracts/common.md#clear-and-simple-design A child that is no background child needs no holder, so the call changes nothing there.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No timer keeps the process alive in place of the child.
   * @evidence contracts/common.md#meaningful-documentation The prose states how several holders work together.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation References of the event loop are the same on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One counter.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Holding computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller that holds must leave. An abandoned child is held no more.
   */
  public hold(): () => void {
    if (!this.background) return ignore;
    if (this.holders++ === 0) this.reference(true);
    let holding = true;
    return () => {
      if (!holding) return;
      holding = false;
      if (--this.holders === 0) this.reference(false);
    };
  }

  /**
   * Let go of the child without ending it: destroy its three pipes and let this
   * process end without it. {@link exited} still settles when the child ends
   * before this process.
   *
   * @evidence contracts/common.md#principled-implementation The pipes close on this side alone, which is the only part this process owns.
   * @evidence contracts/common.md#clear-and-simple-design Ending the child is a separate call, because an owner can need either one alone.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Letting go proves no end, and nothing settles by it.
   * @evidence contracts/common.md#meaningful-documentation The prose states what is released and what still settles.
   * @evidence contracts/portability.md#os-neutral-implementation Node destroys its own handles on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Three streams.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Releasing computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The three pipes close, and neither the child nor its channel keeps the event loop alive.
   */
  public abandon(): void {
    this.reference(false);
    this.abandoned = true;
    for (const stream of [this.stdin, this.stdout, this.stderr])
      stream.destroy();
  }

  private reference(kept: boolean): void {
    if (this.abandoned) return;
    for (const handle of [
      this.process,
      this.process?.channel,
      this.stdin,
      this.stdout,
      this.stderr,
    ] as ({ ref?(): void; unref?(): void } | null | undefined)[]) {
      if (kept) handle?.ref?.();
      else handle?.unref?.();
    }
  }
}

export namespace StartedChild {
  /**
   * How a child ended, or why it never started.
   *
   * @evidence contracts/common.md#principled-implementation The fields are what Node tells at the refusal, the exit and the close.
   * @evidence contracts/common.md#clear-and-simple-design The kind separates a child that never ran from one that ended.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation The members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver owns the record.
   */
  export type End =
    | {
        kind: "refused";

        /** The error of the system. */
        error: Error;
      }
    | {
        kind: "closed";

        /** The exit code, or null after a signal. */
        code: number | null;

        /** The signal that ended the child, or null after an exit. */
        signal: NodeJS.Signals | null;

        /** The first error that Node told of the child, as of a refused signal. */
        error?: Error;
      };

  /**
   * Whether an error of a start says that the system lacks files, processes or
   * memory at the moment.
   *
   * @evidence contracts/common.md#principled-implementation The five codes are those by which a system names a resource that others can give back.
   * @evidence contracts/common.md#clear-and-simple-design One predicate for asynchronous and synchronous starts.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The code decides and never the text.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the answer means.
   * @evidence contracts/portability.md#os-neutral-implementation Node gives the errors of every system these names.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function isShortage(error: unknown): boolean {
    return SHORTAGES.has((error as NodeJS.ErrnoException | undefined)?.code);
  }
}

const SHORTAGES: ReadonlySet<string | undefined> = new Set([
  "EAGAIN",
  "EMFILE",
  "ENFILE",
  "ENOBUFS",
  "ENOMEM",
]);

/** Whether `spawn` threw what the system answered. */
function isRefusal(error: unknown): error is NodeJS.ErrnoException {
  const { errno, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  return typeof errno === "number" && syscall?.startsWith("spawn") === true;
}

function silentOutput(): Readable {
  return new Readable({ read: () => undefined });
}

function ignore(): void {
  // Heard only so that Node does not end the process.
}
