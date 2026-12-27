import type { ChildProcess } from "node:child_process";
import { type Interface, createInterface } from "node:readline";

import { E2ETrace } from "../../internal/E2ETrace";
import { HostProcessStart } from "./HostProcessStart";
import type { ResidentReplyKind } from "./ResidentReplyKind";
import type { ResidentTransformProcessOptions } from "./ResidentTransformProcessOptions";
import type { ResidentTransformRequestOptions } from "./ResidentTransformRequestOptions";
import { ResidentTransformRequests } from "./ResidentTransformRequests";
import type { StartHostProcess } from "./StartHostProcess";

/**
 * Async client for the long-lived `utility-host serve` process.
 *
 * The serve host answers newline-delimited requests within one process; its
 * producer owns project loading, transformed text and update semantics. This
 * class speaks that protocol: each {@link request} writes one JSON line and the
 * host replies with one line, matched FIFO. A transform request
 * (`{"file":...}`) is answered with `{"typescript":...,"found":...}`, and an
 * update request (`{"update":...,"content":...}`) with `{"updated":...}`.
 *
 * One resident process answers every request from one service instead of
 * spawning a fresh `transform` subprocess per call. Client construction does
 * not await startup compilation or certify a custom host's caching behavior.
 *
 * The caller owns disposal. Live requests have no deadline; queue population
 * and reply-line size depend on the caller and host, without a fixed cap. When
 * a pipe of the host ends or breaks, the waiting requests settle at the child's
 * close with its panic text, exit code or signal, or after one second when no
 * close comes.
 *
 * @evidence contracts/common.md#principled-implementation FIFO ownership follows the host's ordered request loop; malformed framing retires all slots, while a valid object with an invalid operation shape consumes and rejects only its own slot.
 * @evidence contracts/common.md#clear-and-simple-design The client owns one child, line reader, queue and terminal state; reply validation and settlement are private transport responsibilities distinct from the service's project policy.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing files and rejected edits remain legitimate negative replies; corrupt lines reject instead of becoming synthetic empty results or being rescued through foreign method replacement.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish operations, startup reuse, caller ownership and uncapped live requests, following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Node receives the executable, separate argv, native cwd and environment directly; supported pipe APIs carry protocol text without platform-specific shell quoting.
 * @evidence contracts/performance.md#efficient-algorithms A cursor advances through the FIFO with amortized constant queue settlement; consumed prefixes compact only when at least half the array has been consumed, and retirement drains outstanding calls once. Request serialization and reply parsing cost observed data/text volume, with caller serialization callbacks adding arbitrary work. Stderr conversion and concatenation scan each chunk plus the retained tail before truncation; native startup and host processing remain delegated.
 * @evidence contracts/performance.md#reuse-equivalent-work One startup-selected host is shared across requests; the client does not memoize responses across edits. Transformed-text state and ordered update behavior belong to the serve producer, not a custom-host cache guarantee established by this client.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Consumed slots release callbacks, settlement removes abort listeners, and retirement clears outstanding state, the ending timer and closes pipes. Stderr has a fixed tail cap, but pending calls and line bytes are uncapped and OS signaling may fail to terminate the child.
 */
export class ResidentTransformProcess {
  private readonly child: ChildProcess;
  private readonly reader: Interface;
  private readonly requests = new ResidentTransformRequests();
  private stderr = "";
  /** Set while the client waits for the cause of a host's end. */
  private ending: NodeJS.Timeout | undefined;

  public constructor(
    options: ResidentTransformProcessOptions,
    start: StartHostProcess = HostProcessStart.alone(HostProcessStart.lock),
    private readonly grace: number = TERMINATION_GRACE_MS,
  ) {
    // Default stdio is "pipe" for stdin/stdout/stderr, which is exactly what the
    // line protocol needs; spelling it out as a string[] would not narrow to
    // StdioOptions, so it is left implicit.
    const nativeArgs = [...options.args];
    const trace = E2ETrace.begin(
      options.binary,
      nativeArgs,
      options,
      "resident-transform",
    );
    this.child = start(options.binary, nativeArgs, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
    });
    E2ETrace.asynchronous(trace, this.child);
    const stdout = this.child.stdout;
    const stdin = this.child.stdin;
    if (stdout === null || stdin === null) {
      this.child.kill();
      throw new Error("ttsc: resident transform host has no stdio pipes");
    }
    this.reader = createInterface({ input: stdout });
    // Readline repeats an error of its input, which nobody else would hear.
    this.reader.on("error", (error) => this.end(error));
    this.reader.on("line", (line) => this.onLine(line));
    // Drive completion off stdout's end, not the process "exit" event: every
    // buffered "line" is delivered before "close", so a reply that arrived just
    // before the host exited still resolves its request instead of racing the
    // exit-time rejection.
    this.reader.on("close", () => this.end());
    this.child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      // Keep only the tail: stderr is consulted for the crash message, and a
      // long resident session can write diagnostics on every failed update.
      this.stderr = (this.stderr + text).slice(-STDERR_TAIL_LIMIT);
    });
    this.child.on("error", (error) => this.fail(error));
    // A dead host's pipes emit "error" (EPIPE on POSIX, often ECONNRESET on
    // Windows). Without these listeners Node turns a pipe error into an uncaught
    // exception that crashes the whole consumer process; route them through
    // end() (stderr is non-critical) so a pipe death fails in-flight requests
    // instead, and also closes the window where stdin.destroyed has not flipped.
    stdin.on("error", (error) => this.end(error));
    stdout.on("error", (error) => this.end(error));
    this.child.stderr?.on("error", () => {});
  }

  /**
   * Send one request to the host and resolve with its validated JSON reply. The
   * host answers in FIFO order; `kind` tells the client which reply shape the
   * payload asks for, so the reply is validated as a well-formed `kind` reply
   * before it resolves. Rejects when the reply is not a valid `kind` reply,
   * when the host has already failed or exited, or if writing the request
   * fails.
   *
   * An abort before enqueueing affects only this call. Once enqueued, aborting
   * retires the whole FIFO because the reply stream has no request identifiers.
   * Serialization failure leaves the healthy host available for another call.
   * Payload serialization can invoke caller-defined conversion; exceptional
   * thrown values can also execute or fail conversion while being normalized.
   *
   * @evidence contracts/common.md#principled-implementation Each queued request carries its expected operation and resolves only from its own validated FIFO reply; cancellation after enqueueing retires the stream to prevent shifted reply ownership.
   * @evidence contracts/common.md#clear-and-simple-design The captured signal and the host's first failure are checked again after serialization. A conversion that produces no JSON value owns no queue slot. Settlement removes the listener from that same signal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cancellation does not remove a positional reply and continue under a false framing assumption; invalid replies cannot masquerade as missing files or rejected edits.
   * @evidence contracts/common.md#meaningful-documentation The separate lifecycle paragraph explains which failures affect one caller and which retire the shared host, applying the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Requests are JSON data written through the existing native pipe; filenames remain producer-owned values rather than command strings or assumed POSIX paths.
   * @evidence contracts/performance.md#efficient-algorithms Serialization visits supplied properties and encoded data, with caller-defined conversion costs not bounded by final JSON size. FIFO insertion and ordered settlement have amortized constant queue work; reply text parsing precedes fixed field checks, and host execution is delegated.
   * @evidence contracts/performance.md#reuse-equivalent-work File requests share the existing producer's committed transformation; effectful updates keep distinct ordered slots, and the client caches no response across producer state transitions.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each pending call owns resolver callbacks and at most one abort listener; settlement removes the listener and queue reference, while cancellation retires every outstanding call. Live uncancelled work has no implicit timeout or queue cap.
   */
  public request(
    payload: Record<string, unknown>,
    kind: ResidentReplyKind,
    options: ResidentTransformRequestOptions = {},
  ): Promise<Record<string, unknown>> {
    if (this.requests.failure !== undefined) {
      return Promise.reject(this.requests.failure);
    }
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(cancelledError(signal));
    const stdin = this.child.stdin!;
    if (stdin.destroyed)
      this.end(new Error("ttsc: resident transform host stdin is closed"));
    let line: string;
    try {
      const json = JSON.stringify(payload);
      if (json === undefined)
        throw new Error("ttsc: resident transform request has no JSON value");
      line = `${json}\n`;
    } catch (error) {
      return Promise.reject(asError(error));
    }
    // Conversion can cancel this call or retire the stream before this
    // request owns a reply. Neither outcome can leave a queue slot (#3501).
    if (this.requests.failure !== undefined)
      return Promise.reject(this.requests.failure);
    if (signal?.aborted) return Promise.reject(cancelledError(signal));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const pending = this.requests.add(
        kind,
        resolve,
        reject,
        signal,
        (request) => this.cancel(request, signal!),
      );
      if (signal?.aborted) {
        pending.abort!();
        return;
      }
      // An ending host reads nothing. The request waits with the others for the
      // cause.
      if (this.ending !== undefined) return;
      const unwritten = (error: Error): void =>
        this.end(
          new Error(
            `ttsc: resident transform host could not write a request: ${error.message}`,
          ),
        );
      try {
        stdin.write(line, (error) => {
          if (error !== null && error !== undefined && !pending.settled)
            unwritten(error);
        });
      } catch (error) {
        unwritten(asError(error));
      }
    });
  }

  /**
   * Retire the client, reject in-flight requests and attempt child termination.
   * Safe to call more than once; this void operation does not await child close
   * or prove OS signaling succeeded.
   *
   * @evidence contracts/common.md#principled-implementation Failure becomes terminal before all queued callers are rejected, so buffered lines cannot settle new callers after disposal.
   * @evidence contracts/common.md#clear-and-simple-design Disposal reuses the transport retirement path and preserves the child's real exit error when it has already died.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cleanup uses supported child and stream APIs and rejects outstanding calls rather than synthesizing successful results. Destroy/signal attempts are not a child-close receipt or a guaranteed process-tree shutdown.
   * @evidence contracts/common.md#meaningful-documentation The native comment states caller-visible rejection and idempotence, following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Node destroys its own pipes and performs child signaling with its supported platform behavior; no process-tree shell command or signal assumption is imposed on callers.
   * @evidence contracts/performance.md#efficient-algorithms The queue is detached once and each outstanding request is settled once, making shutdown linear in pending population.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal ends the shared producer rather than computing or validating a reusable result.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Retirement removes all abort listeners, queue references and pipes; a single unreferenced grace timer attempts forced termination and is cleared on exit. OS failure to signal can still leave a running child.
   */
  public dispose(): void {
    if (this.requests.failure !== undefined) return;
    // If the host already died, reject with its real exit error (stderr + exit
    // code) rather than a bland "disposed" message.
    this.fail(
      this.child.exitCode !== null || this.child.signalCode !== null
        ? this.exitError()
        : new Error("ttsc: resident transform host disposed"),
    );
  }

  private onLine(line: string): void {
    if (this.requests.accept(line)) this.terminate();
  }

  /**
   * Fail with the host's own cause after one of its pipes ended or broke.
   *
   * A dying host closes its pipes before Node learns its exit code, and stdout
   * can end before the panic text is read from stderr. The child's `close`
   * comes after all of them, so the waiting requests settle there. A host that
   * lives on, or a descendant that holds its stderr, never lets `close` come;
   * the grace period bounds the wait for those.
   *
   * @param broken The pipe's error, which stays the cause unless the host turns
   *   out to have died of something else.
   */
  private end(broken?: Error): void {
    if (this.requests.failure !== undefined || this.ending !== undefined)
      return;
    const settle = (): void => {
      const died =
        this.child.signalCode !== null || (this.child.exitCode ?? 0) !== 0;
      this.fail(broken === undefined || died ? this.exitError() : broken);
    };
    this.ending = setTimeout(settle, this.grace);
    this.child.once("close", settle);
  }

  private fail(error: Error): void {
    if (!this.requests.retire(error)) return;
    this.terminate();
  }

  private cancel(pending: PendingRequest, signal: AbortSignal): void {
    if (pending.settled) return;
    this.requests.settle(pending, cancelledError(signal));
    this.fail(
      new Error(
        `ttsc: resident transform host retired after another request was cancelled${abortDetail(
          signal,
        )}${stderrSuffix(this.stderr)}`,
      ),
    );
  }

  private terminate(): void {
    clearTimeout(this.ending);
    this.reader.close();
    this.child.stdout?.destroy();
    this.child.stderr?.destroy();
    const stdin = this.child.stdin;
    if (stdin !== null && !stdin.destroyed) stdin.destroy();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    try {
      this.child.kill();
    } catch {
      // A failed cooperative signal does not cancel the forced attempt.
    }
    const force = setTimeout(() => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        return;
      }
      try {
        this.child.kill("SIGKILL");
      } catch {
        // The host exited between the liveness check and the forced signal.
      }
    }, this.grace);
    force.unref();
    this.child.once("exit", () => clearTimeout(force));
  }

  private exitError(): Error {
    const detail = this.stderr.trim();
    if (detail.length !== 0) {
      return new Error(detail);
    }
    // Read the child's own exit fields (set synchronously by Node) so the
    // message is accurate even before this instance's "exit" handler would run.
    const code = this.child.exitCode;
    const signalCode = this.child.signalCode;
    if (code === null && signalCode === null)
      return new Error("ttsc: resident transform host closed its output");
    const signal = signalCode === null ? "" : `, signal ${signalCode}`;
    return new Error(
      `ttsc: resident transform host exited (code ${code ?? "null"}${signal})`,
    );
  }
}

/** Cap on retained stderr so a long-lived host cannot grow it without bound. */
const STDERR_TAIL_LIMIT = 64 * 1024;

/**
 * How long an ending host may take to tell its cause, and a cooperative one to
 * shut down before it is forced.
 */
const TERMINATION_GRACE_MS = 1_000;

type PendingRequest = ReturnType<ResidentTransformRequests["add"]>;

function cancelledError(signal: AbortSignal): Error {
  const error = new Error(
    `ttsc: resident transform request cancelled${abortDetail(signal)}`,
  );
  error.name = "AbortError";
  return error;
}

function abortDetail(signal: AbortSignal): string {
  const reason = signal.reason;
  if (reason === undefined) return "";
  try {
    return `: ${reason instanceof Error ? reason.message : String(reason)}`;
  } catch {
    return "";
  }
}

function stderrSuffix(stderr: string): string {
  const detail = stderr.trim();
  return detail.length === 0 ? "" : `: ${detail}`;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
