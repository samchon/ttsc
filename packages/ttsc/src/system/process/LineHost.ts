import { StringDecoder } from "node:string_decoder";

import { CallbackScope } from "./CallbackScope";
import type { StartedChild } from "./StartedChild";

/**
 * A child that answers in lines, from its first request to its proven end.
 *
 * A line ends at `\n`, with an optional `\r` before it, and at nothing else.
 * `node:readline` also ends one at a lone `\r`, and Node 24.0 at U+2028, which
 * `JSON.stringify` leaves as it is. A line has no limit of length. Text after
 * the last `\n` is no message.
 *
 * The host is lost once, and `failed` is told why. A refused start and a throw
 * of `line` are told at once. A pipe that broke or ended is not the cause yet:
 * a dying child closes its pipes before Node knows its exit code and its last
 * words. The host then waits until the child has closed, at most for the grace
 * period, because a child can live on and a descendant can keep a pipe. Replies
 * that lay in the pipe still arrive, also when the thread was busy for the
 * whole period. Reading them takes at most one period more.
 *
 * The owner of a lost host calls {@link close} or {@link abandon} itself.
 *
 * @evidence contracts/common.md#principled-implementation The child's close is the point after which no output and no exit code can follow, so the cause is read there.
 * @evidence contracts/common.md#clear-and-simple-design One owner of framing, loss and shutdown. The protocol and the pairing of replies belong to the caller, and the process to StartedChild.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A deadline ends a wait and never claims that the child ended.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a line is, when the loss is told and who ends the child.
 * @evidence contracts/portability.md#os-neutral-implementation Pipes and events of Node carry the protocol, and both line ends of the systems are read.
 * @evidence contracts/performance.md#efficient-algorithms Only a new chunk is searched, and the pieces of a line are joined once at its end.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Which requests share a child is decided by its owner.
 * @evidence contracts/performance.md#bound-retention-and-release-resources It keeps one unfinished line without a limit and at most 65,536 UTF-16 units of error output. Closing releases listeners, timers and pipes.
 */
export class LineHost {
  private readonly grace: number;
  private readonly keep: boolean;
  /** The protocol, until the host is closed or abandoned. */
  private readonly protocol: CallbackScope;
  /** What goes on while the host closes. */
  private readonly retiring: CallbackScope;
  private readonly decoder = new StringDecoder("utf8");
  /** The beginning of a line whose end has not come. */
  private readonly pieces: string[] = [];
  /** How often output has arrived. */
  private chunks = 0;
  private tail = "";
  private lost: Error | undefined;
  /** The first error of a pipe. */
  private broken: Error | undefined;
  /** Whether the host waits for the cause of its loss. */
  private ending = false;
  private retirement: Promise<LineHost.Retired> | undefined;

  /**
   * Listens at once. Nothing is told before the constructor returned.
   *
   * @param options The child and its owner.
   */
  public constructor(private readonly options: LineHost.Options) {
    this.grace = options.graceMs ?? GRACE_MS;
    this.keep = options.keep ?? true;
    this.protocol = new CallbackScope((error) => {
      // What the owner throws while it is told of the loss is its own error.
      if (this.lost !== undefined) throw error;
      this.lose(error);
    }, options.clock);
    this.retiring = new CallbackScope((error) => {
      throw error;
    }, options.clock);
    const { child } = options;
    const { stdin, stdout, stderr } = child;

    this.protocol.listen("output", stdout, "data", (chunk) => this.read(chunk));
    for (const event of ["end", "close"])
      this.protocol.listen("output", stdout, event, () => this.expectEnd());
    for (const stream of [stdin, stdout])
      this.protocol.listen("pipe", stream, "error", (error: Error) =>
        this.expectEnd(error),
      );
    if (child.process !== undefined)
      this.protocol.listen("child", child.process, "error", (error: Error) =>
        this.lose(error),
      );
    this.protocol.follow(
      "child",
      child.exited.then((end) => {
        if (end.kind === "refused") this.lose(end.error);
        else this.expectEnd();
      }),
    );

    for (const stream of [stdin, stdout, stderr])
      this.retiring.listen("pipe", stream, "error", (error: Error) => {
        this.broken ??= error;
      });
    if (options.stderr === "drain") stderr.resume();
    else {
      const words = new StringDecoder("utf8");
      this.retiring.listen("words", stderr, "data", (chunk) => {
        this.tail = (this.tail + decode(words, chunk)).slice(-TAIL_LIMIT);
      });
    }
  }

  /** Why the host was lost, or undefined while it can answer. */
  public get failure(): Error | undefined {
    return this.lost;
  }

  /** The end of the child's error output. Empty when it is only drained. */
  public get stderr(): string {
    return this.tail;
  }

  /** How the child ended, or undefined while it runs or when it never did. */
  public get exit(): LineHost.Exit | undefined {
    const { process: child, refused, running } = this.options.child;
    return child === undefined || refused || running
      ? undefined
      : { code: child.exitCode, signal: child.signalCode };
  }

  /**
   * Send one line. The host adds its end.
   *
   * A host that is lost or closed takes nothing. Neither does one that waits
   * for the cause of its end: `failed` then tells the owner of every request
   * that is still open. A line that cannot be written loses the host in the
   * same way.
   *
   * @evidence contracts/common.md#principled-implementation A failed write is one more sign of the child's end, so it waits for the same cause.
   * @evidence contracts/common.md#clear-and-simple-design There is one way to learn of a loss, and the call has no answer of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A full pipe is no failure, and a failed write is never taken for a sent one.
   * @evidence contracts/common.md#meaningful-documentation The prose states when a line is not sent and who is told.
   * @evidence contracts/portability.md#os-neutral-implementation The text goes through a pipe, and no shell reads it.
   * @evidence contracts/performance.md#efficient-algorithms One write per line.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every line is a request of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Node holds the line until the child has read it. The number of waiting lines has no limit here.
   */
  public write(line: string): void {
    if (this.over || this.ending) return;
    const { stdin } = this.options.child;
    if (stdin.destroyed) {
      this.expectEnd(new Error(`${this.options.name} stdin is closed`));
      return;
    }
    const unwritten = (reason: unknown): void =>
      this.expectEnd(
        new Error(
          `${this.options.name} could not write a request: ${
            reason instanceof Error ? reason.message : String(reason)
          }`,
          { cause: reason },
        ),
      );
    try {
      stdin.write(`${line}\n`, (error) => {
        if (error) unwritten(error);
      });
    } catch (error) {
      unwritten(error);
    }
  }

  /**
   * Why the child is of no more use: its error output, else its exit, else that
   * it closed its output while it ran on.
   *
   * @evidence contracts/common.md#principled-implementation The child's own words explain an end better than its exit code, and a missing exit is not reported as one.
   * @evidence contracts/common.md#clear-and-simple-design One text for every kind of host, under the name its owner gave.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is guessed from a pipe about the exit.
   * @evidence contracts/common.md#meaningful-documentation The summary states the order of the three answers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The code and the signal are what Node reports.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One text is composed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One text is composed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the error.
   */
  public reason(): Error {
    const { name } = this.options;
    const words = this.tail.trim();
    if (words.length !== 0) return new Error(words);
    const { exit } = this;
    if (exit === undefined) return new Error(`${name} closed its output`);
    const signal = exit.signal === null ? "" : `, signal ${exit.signal}`;
    return new Error(`${name} exited (code ${exit.code ?? "null"}${signal})`);
  }

  /**
   * End the child and wait for the proof.
   *
   * The child gets the end of its input and the grace period to finish. A pipe
   * that nobody reads delays that end, so its delivery has the same limit. Then
   * the child is killed, and its pipes have the period once more to close. The
   * limits begin after the present call stack, so a caller that keeps the
   * thread busy takes no time from the child.
   *
   * Neither `line` nor `failed` is called afterwards. A repeated call returns
   * the same promise.
   *
   * @returns How the child ended. Whether that is a failure is the caller's
   *   decision. Rejects only when nothing proves the end; the child and its
   *   pipes are abandoned then.
   * @evidence contracts/common.md#principled-implementation Only the close of the child with its pipes resolves the promise, and each limit starts when the step it bounds can begin.
   * @evidence contracts/common.md#clear-and-simple-design One sequence of delivery, grace, force and join, with one timer at a time.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An end that is not proven rejects before the pipes are released, because releasing them makes Node report a close.
   * @evidence contracts/common.md#meaningful-documentation The steps, their limits and both outcomes are stated.
   * @evidence contracts/portability.md#os-neutral-implementation The end of the input asks a child to finish on every system, also where a cooperative signal does not exist.
   * @evidenceExclude contracts/performance.md#efficient-algorithms At most three timers after each other.
   * @evidence contracts/performance.md#reuse-equivalent-work Every caller shares one promise.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Output is read and dropped until the end. Both outcomes release every timer and listener.
   */
  public close(): Promise<LineHost.Retired> {
    return (this.retirement ??= this.retire());
  }

  /**
   * Destroy the pipes and stop the child by signals, without a proof of its
   * end. It does nothing for a host that closes already.
   *
   * @evidence contracts/common.md#principled-implementation The child is asked and then forced by its own owner.
   * @evidence contracts/common.md#clear-and-simple-design It is the end for an owner that cannot wait, and `close` the one for an owner that starts a successor.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is returned, because nothing is proven.
   * @evidence contracts/common.md#meaningful-documentation The summary states what is missing in comparison with `close`.
   * @evidence contracts/portability.md#os-neutral-implementation Node delivers the signals in the way of the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Three streams and two signals.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Ending computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The pipes close at once. The child keeps this process alive until it has ended, so the forced signal can still be sent.
   */
  public abandon(): void {
    if (this.retirement !== undefined) return;
    this.detach();
    const { child } = this.options;
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.destroy();
    child.stop(this.grace);
  }

  /** Whether nobody hears a line or a failure any more. */
  private get over(): boolean {
    return this.lost !== undefined || this.protocol.closed;
  }

  private read(chunk: Buffer | string): void {
    if (this.over) return;
    ++this.chunks;
    const text = decode(this.decoder, chunk);
    let from = 0;
    for (
      let at = text.indexOf("\n");
      at !== -1;
      at = text.indexOf("\n", from)
    ) {
      this.pieces.push(text.slice(from, at));
      from = at + 1;
      const line = this.pieces.splice(0).join("");
      this.options.line(line.endsWith("\r") ? line.slice(0, -1) : line);
      if (this.over) return;
    }
    if (from < text.length) this.pieces.push(text.slice(from));
  }

  /**
   * Wait for the child's close and tell its cause.
   *
   * @param broken The error of a pipe. It stays the cause unless the child
   *   turns out to have died of something else.
   */
  private expectEnd(broken?: Error): void {
    if (this.over || this.ending) return;
    this.ending = true;
    const settle = (): void => {
      const { exit } = this;
      const died =
        exit !== undefined && (exit.signal !== null || exit.code !== 0);
      this.lose(broken === undefined || died ? this.reason() : broken);
    };
    // An owner that kept the thread busy finds the timer due before the pipes
    // were read, and what lies in them was sent in time. One turn reads each
    // pipe. What a dead child left there can take more.
    const look = (): void => {
      const { chunks } = this;
      this.protocol.soon("end", () => {
        if (this.options.child.running || this.chunks === chunks) settle();
        else look();
      });
    };
    const readOn = (): void => {
      look();
      // A descendant that keeps the pipe can write without an end.
      this.protocol.later("end", settle, this.grace, this.keep);
    };
    this.protocol.later("end", readOn, this.grace, this.keep);
    this.protocol.follow("end", this.options.child.ended.then(settle));
  }

  private lose(error: Error): void {
    if (this.over) return;
    this.lost = error;
    this.pieces.length = 0;
    this.options.failed(error);
  }

  private detach(): void {
    this.protocol.close();
    this.pieces.length = 0;
  }

  private retire(): Promise<LineHost.Retired> {
    this.detach();
    const { child, name } = this.options;
    // Without a listener the output still has to leave the pipe.
    child.stdout.resume();
    return new Promise((resolve, reject) => {
      let delivered = false;
      let forced = false;
      let withdraw = (): void => undefined;
      const next = (step: string, run: () => void): void => {
        withdraw();
        withdraw = this.retiring.later(step, run, this.grace, this.keep);
      };
      const force = (): void => {
        delivered = true;
        if (child.running) {
          forced = true;
          child.signal("SIGKILL");
        }
        next("join", () => {
          this.retiring.close();
          reject(new Error(`${name} did not close after termination`));
          child.abandon();
        });
      };
      const deliver = (): void => {
        if (delivered) return;
        delivered = true;
        next("grace", force);
      };
      void child.ended.then((end) => {
        this.retiring.close();
        const error = this.broken ?? end.error;
        const { code, signal } =
          end.kind === "refused" ? { code: null, signal: null } : end;
        resolve({
          code,
          signal,
          forced,
          ...(error === undefined ? {} : { error }),
        });
      });
      if (child.stdin.destroyed) deliver();
      else {
        child.stdin.end(deliver);
        this.retiring.microtask("delivery", () => {
          if (!delivered) next("delivery", force);
        });
      }
    });
  }
}

export namespace LineHost {
  /**
   * What a host needs from its owner.
   *
   * @evidence contracts/common.md#principled-implementation The two functions are all that a protocol above lines needs to hear.
   * @evidence contracts/common.md#clear-and-simple-design Each option states one decision in which owners differ.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning, and its default where it has one.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The host states how long it keeps them.
   */
  export interface Options {
    child: StartedChild;

    /**
     * Takes each line before the next one is read, also one that nobody asked
     * for. A throw loses the host.
     *
     * @evidence contracts/common.md#principled-implementation Only the protocol of the owner can tell a reply from an unasked message.
     * @evidence contracts/common.md#clear-and-simple-design It gets the text without its end.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the order and what a throw does.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The host keeps no line that it has given.
     */
    line: (line: string) => void;

    /**
     * Told once why the host was lost.
     *
     * @evidence contracts/common.md#principled-implementation There is one cause, however many signs of the end came.
     * @evidence contracts/common.md#clear-and-simple-design The owner answers all its open requests here and ends the host.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states what it is told and how often.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The host releases it when it closes.
     */
    failed: (error: Error) => void;

    /** How messages call the host, such as `ttsc: resident check host`. */
    name: string;

    /** Whether the end of the error output is kept or only read. */
    stderr: "tail" | "drain";

    /** Milliseconds for each wait; 1,000 by default. */
    graceMs?: number;

    clock?: CallbackScope.Clock;

    /** Whether the waits keep this process alive; true by default. */
    keep?: boolean;
  }

  /**
   * How a process ended.
   *
   * @evidence contracts/common.md#principled-implementation The two values are what Node tells at the exit.
   * @evidence contracts/common.md#clear-and-simple-design One of them is null.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states when it is null.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver owns the record.
   */
  export interface Exit {
    /** The exit code, or null after a signal. */
    code: number | null;

    /** The signal, or null after an exit. */
    signal: NodeJS.Signals | null;
  }

  /**
   * The proven end of a host. A child that never started has neither a code nor
   * a signal, but an error.
   *
   * @evidence contracts/common.md#principled-implementation It is made at the child's close, so every member is final.
   * @evidence contracts/common.md#clear-and-simple-design It reports facts and leaves the verdict to the owner.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The receiver owns the record.
   */
  export interface Retired extends Exit {
    /** Whether the host sent the forced signal to a child that still ran. */
    forced: boolean;

    /** The refusal or the first error of a pipe, also after an exit with 0. */
    error?: Error;
  }
}

const GRACE_MS = 1_000;

/** UTF-16 units of error output that are kept. */
const TAIL_LIMIT = 64 * 1024;

function decode(decoder: StringDecoder, chunk: Buffer | string): string {
  return typeof chunk === "string" ? chunk : decoder.write(chunk);
}
