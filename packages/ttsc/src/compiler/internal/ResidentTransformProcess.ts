import { E2ETrace } from "../../internal/E2ETrace";
import { HostProcessStart } from "../../system/process/HostProcessStart";
import { LineHost } from "../../system/process/LineHost";
import { LineRequests } from "../../system/process/LineRequests";
import type { StartHostProcess } from "../../system/process/StartHostProcess";
import { StartedChild } from "../../system/process/StartedChild";
import type { ResidentReplyKind } from "./ResidentReplyKind";
import type { ResidentTransformProcessOptions } from "./ResidentTransformProcessOptions";
import { ResidentTransformReply } from "./ResidentTransformReply";
import type { ResidentTransformRequestOptions } from "./ResidentTransformRequestOptions";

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
 * and reply-line size depend on the caller and host, without a fixed cap.
 * `LineHost` tells the cause that settles the requests of a lost host.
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
  private readonly host: LineHost;
  private readonly requests = new LineRequests<
    ResidentReplyKind,
    Record<string, unknown>
  >();

  public constructor(
    options: ResidentTransformProcessOptions,
    start: StartHostProcess = HostProcessStart.alone(HostProcessStart.lock),
    grace?: number,
  ) {
    const nativeArgs = [...options.args];
    const trace = E2ETrace.begin(
      options.binary,
      nativeArgs,
      options,
      "resident-transform",
    );
    this.host = new LineHost({
      child: StartedChild.start(() => {
        // Every stream is a pipe by default.
        const child = start(options.binary, nativeArgs, {
          cwd: options.cwd,
          env: options.env,
          windowsHide: true,
        });
        E2ETrace.asynchronous(trace, child);
        return child;
      }),
      failed: (error) => this.retire(error),
      graceMs: grace,
      line: (line) => this.read(line),
      name: "ttsc: resident transform host",
      stderr: "tail",
    });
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
    let line: string;
    try {
      line = JSON.stringify(payload);
      if (line === undefined)
        throw new Error("ttsc: resident transform request has no JSON value");
    } catch (error) {
      return Promise.reject(asError(error));
    }
    // Conversion can cancel this call or retire the stream before this
    // request owns a reply. Neither outcome can leave a queue slot (#3501).
    if (this.requests.failure !== undefined)
      return Promise.reject(this.requests.failure);
    if (signal?.aborted) return Promise.reject(cancelledError(signal));
    const reply = this.requests.add(
      kind,
      signal && {
        signal,
        reason: () => cancelledError(signal),
        // Nobody stops a host in the middle of a request, so it ends.
        cancelled: () =>
          this.retire(
            new Error(
              `ttsc: resident transform host retired after another request was cancelled${abortDetail(
                signal,
              )}${stderrSuffix(this.host.stderr)}`,
            ),
          ),
      },
    );
    // A host that ends takes no line. The request waits with the others for the
    // cause.
    this.host.write(line);
    return reply;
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
    this.retire(
      this.host.exit !== undefined
        ? this.host.reason()
        : new Error("ttsc: resident transform host disposed"),
    );
  }

  /**
   * Give one line to the request it answers. A line that is no reply, or that
   * nobody asked for, leaves no place certain and ends the host. A reply of
   * another operation rejects its own request alone.
   */
  private read(line: string): void {
    const text = line.trim();
    if (text.length === 0) return;
    const kind = this.requests.current;
    if (kind === undefined) {
      this.retire(
        new Error("ttsc: resident transform host sent an unsolicited reply"),
      );
      return;
    }
    const reply = ResidentTransformReply.parse(text);
    if (reply === undefined)
      this.retire(
        new Error(
          `ttsc: resident transform host sent a malformed reply: ${echoLine(text)}`,
        ),
      );
    else
      this.requests.answer(
        ResidentTransformReply.isValid(reply, kind)
          ? reply
          : new Error(
              `ttsc: resident transform host sent an invalid ${kind} reply: ${echoLine(text)}`,
            ),
      );
  }

  private retire(error: Error): void {
    if (this.requests.retire(error)) this.host.abandon();
  }
}

/** Cap on how much of an offending line an error message echoes back. */
const REPLY_ECHO_LIMIT = 200;

function echoLine(line: string): string {
  return line.length > REPLY_ECHO_LIMIT
    ? `${line.slice(0, REPLY_ECHO_LIMIT)}…`
    : line;
}

function cancelledError(signal: AbortSignal): Error {
  const error = new Error(
    `ttsc: resident transform request cancelled${abortDetail(signal)}`,
  );
  error.name = "AbortError";
  return error;
}

function abortDetail(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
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
