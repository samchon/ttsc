import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { type Interface, createInterface } from "node:readline";
import { MessageChannel } from "node:worker_threads";

import { E2ETrace } from "../../internal/E2ETrace";
import type { ResidentCheckProcessOptions } from "./ResidentCheckProcessOptions";
import type { ResidentCheckResult } from "./ResidentCheckResult";
import type { StartHostProcess } from "./StartHostProcess";
import { parseWorkspaceCheckConfigs } from "./parseWorkspaceCheckConfigs";

/**
 * FIFO JSON-line transport for a `check-serve` sidecar.
 *
 * A watch session serializes cycles, but the client still queues replies so a
 * caller cannot accidentally pair a late response with the next request. Any
 * framing failure retires the process; the launcher can fall back to an
 * ordinary one-shot command after joining the original child. An unjoined child
 * cannot authorize that replacement.
 *
 * The caller owns disposal. Requests have no deadline, and outstanding request
 * count and reply-line size are not capped; a slow live check remains pending.
 * Retirement stops JSON-line assembly, drains raw output, and waits for actual
 * close. A one-second grace period starts after stdin finishes, followed by
 * forced termination and a one-second join deadline. Pending stdin writes have
 * a one-second flush deadline, which ends a host that owes a reply and closes
 * the input of any other one. An unjoined
 * deadline releases this client's pipes, request listeners, timers and
 * event-loop process reference while keeping joining failed; the client object
 * still holds its ChildProcess. It neither kills unrelated descendants nor
 * certifies their termination. A forced or unjoined process is not a graceful
 * shutdown.
 *
 * WARNING (samchon/ttsc#1758): the launcher's loop also runs synchronous work,
 * such as a plugin's build. After it, Node runs the expired timers before it
 * delivers what happened meanwhile, so a judgment at the deadline killed
 * children whose EOF was not sent yet and gave up children that had ended well,
 * however short the block was. The flush deadline therefore kills no idle host,
 * and the join deadline first lets the loop deliver what is ready.
 *
 * @evidence contracts/common.md#principled-implementation One positional reply consumes one queued cycle; invalid framing or shape retires the stream so a delayed reply cannot answer a different cycle.
 * @evidence contracts/common.md#clear-and-simple-design One client owns its child, line reader, FIFO and failure state; private parsing and settlement keep transport policy separate from the watch coordinator's fallback.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Protocol validation uses the declared reply fields, and transport failure is rejection rather than a fabricated successful check or a consumer-specific recovery.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain FIFO ownership, retirement, caller disposal and the absence of request bounds, following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Node spawns the supplied native executable with an argv array and pipe streams, without shell quoting; cwd and environment retain caller-provided native semantics.
 * @evidence contracts/performance.md#efficient-algorithms A head cursor consumes replies with amortized constant queue work and failure drains outstanding requests once. Writing and decoding visit line bytes; caller-defined serialization belongs to the client. Stderr decoding and concatenation scan the new chunk plus retained tail before truncation. Native spawn, check execution and shutdown completion remain delegated and event-loop scheduled.
 * @evidence contracts/performance.md#reuse-equivalent-work One startup-selected child is shared across FIFO cycles, but its native session can update or reconstruct Program generations. Changed/external paths travel with each request and the watch owner replaces the process on configuration/plugin identity changes; the client does not reuse a response or certify every custom host's internal Program cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each settled slot releases its request; retirement clears the queue, stops line assembly and drains raw output until actual close or the failed join deadline. That deadline releases owned transport handles and callbacks without claiming the physical child or unrelated descendants joined; live request count and line bytes have no fixed cap.
 */
export class ResidentCheckProcessHost {
  private readonly child: ChildProcess;
  private readonly pending: (PendingRequest | undefined)[] = [];
  private pendingHead = 0;
  private readonly reader: Interface;
  private failure: Error | undefined;
  private stderr = "";
  private readonly exited: Promise<void>;
  private closing = false;
  private didClose = false;
  private forced = false;
  /** Whether a reply was still owed when the caller asked for the stop. */
  private stoppedBusy = false;
  private flushDeadline: NodeJS.Timeout | undefined;
  private terminationTimer: NodeJS.Timeout | undefined;
  private terminationDeadline: NodeJS.Timeout | undefined;
  private releaseTransport: (() => void) | undefined;

  public constructor(
    options: ResidentCheckProcessOptions,
    start: StartHostProcess,
    private readonly grace: number = TERMINATION_GRACE_MS,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    const nativeArgs = [...options.args];
    const trace = E2ETrace.begin(
      options.binary,
      nativeArgs,
      options,
      "resident-check",
    );
    this.child = start(options.binary, nativeArgs, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
    });
    E2ETrace.asynchronous(trace, this.child);
    let onChildClose: (() => void) | undefined;
    this.exited = new Promise<void>((resolve, reject) => {
      onChildClose = () => {
        this.didClose = true;
        clearTimeout(this.flushDeadline);
        clearTimeout(this.terminationTimer);
        clearTimeout(this.terminationDeadline);
        this.releaseTransport = undefined;
        this.reader?.close();
        resolve();
      };
      this.child.once("close", onChildClose);
      this.rejectExit = reject;
    });
    // Legacy dispose initiates retirement without returning a promise. Keep its
    // rejected join observable to awaiters without an unhandled rejection.
    void this.exited.catch(() => {});
    const stdin = this.child.stdin;
    const stdout = this.child.stdout;
    if (stdin === null || stdout === null) {
      this.child.kill();
      throw new Error("ttsc: resident check host has no stdio pipes");
    }
    this.reader = createInterface({ input: stdout });
    const onLine = (line: string) => this.onLine(line);
    const onReaderClose = () => {
      if (this.failure === undefined) this.fail(this.exitError());
    };
    const onStderr = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.stderr = (this.stderr + text).slice(-STDERR_TAIL_LIMIT);
    };
    const onError = (error: Error) => this.fail(error);
    // Readline repeats an error of its input, which nobody else would hear.
    this.reader.on("error", onError);
    this.reader.on("line", onLine);
    this.reader.on("close", onReaderClose);
    this.child.stderr?.on("data", onStderr);
    this.child.on("error", onError);
    stdin.on("error", onError);
    stdout.on("error", onError);
    this.child.stderr?.on(
      "error",
      ResidentCheckProcessHost.ignoreTransportError,
    );
    this.releaseTransport = () => {
      clearTimeout(this.flushDeadline);
      clearTimeout(this.terminationTimer);
      clearTimeout(this.terminationDeadline);
      this.reader.off("line", onLine);
      this.reader.off("close", onReaderClose);
      this.reader.close();
      if (onChildClose !== undefined) this.child.off("close", onChildClose);
      this.child.off("error", onError);
      this.child.on("error", ResidentCheckProcessHost.ignoreTransportError);
      this.child.stderr?.off("data", onStderr);
      for (const stream of [stdin, stdout, this.child.stderr]) {
        stream?.off("error", onError);
        stream?.off("error", ResidentCheckProcessHost.ignoreTransportError);
        stream?.on("error", ResidentCheckProcessHost.ignoreTransportError);
        stream?.destroy();
      }
      this.child.unref();
    };
  }

  /**
   * Write one caller-serialized JSON line and wait for its reply.
   *
   * Replies are paired with requests in FIFO order. A request made after the
   * process failed, or whose line cannot be written, rejects with the failure
   * that retired the process, so the caller can fall back to a one-shot check
   * for that cycle.
   *
   * A closed input retires the host and rejects its other pending calls.
   *
   * @evidence contracts/common.md#principled-implementation The caller supplies one serialized line, and each successfully enqueued call keeps its own FIFO slot until a validated reply or shared retirement settles it.
   * @evidence contracts/common.md#clear-and-simple-design Pre-write validation remains local; write failures use the same settlement and retirement operations as pipe and protocol failure.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A closed pipe retires all pending requests rather than treating the host as healthy with one exceptional caller.
   * @evidence contracts/common.md#meaningful-documentation Separate paragraphs document serialized input, reply ordering, rejection scope and closed-input effects, applying the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation JSON lines pass native change paths as data over Node's stdin stream, without constructing a shell command or converting native separators.
   * @evidence contracts/performance.md#efficient-algorithms Writing visits serialized input bytes; enqueueing and settlement have amortized constant queue work plus reply parsing. Native check work is delegated rather than bounded by transport cost.
   * @evidence contracts/performance.md#reuse-equivalent-work Each cycle is sent to the existing fixed-configuration Program owner; changes are effectful transitions and are not coalesced merely because request values match.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The transport retains one resolver pair and its queued line per outstanding call until reply or retirement; live requests wait without an implicit timeout or population limit.
   */
  public request(line: string): Promise<HostResult> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const stdin = this.child.stdin;
    if (stdin === null || stdin.destroyed) {
      const error = new Error("ttsc: resident check host stdin is closed");
      this.fail(error);
      return Promise.reject(error);
    }
    return new Promise<HostResult>((resolve, reject) => {
      const pending: PendingRequest = { reject, resolve, settled: false };
      this.pending.push(pending);
      try {
        stdin.write(line, (error) => {
          if (error === null || error === undefined || pending.settled) return;
          this.settle(pending, error);
          this.fail(error);
        });
      } catch (error) {
        const reason = asError(error);
        this.settle(pending, reason);
        this.fail(reason);
      }
    });
  }

  /**
   * Retire the sidecar: reject pending requests and close its request stream.
   * Idempotent; a process that already failed is left as is.
   *
   * @evidence contracts/common.md#principled-implementation Setting failure before rejecting the detached FIFO makes disposal terminal; subsequent replies and requests cannot revive the child.
   * @evidence contracts/common.md#clear-and-simple-design Disposal enters the same retirement path as transport failure instead of maintaining a second cleanup sequence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cleanup ends the actual owned streams and attempts child termination; it does not disguise a pending request as a successful result.
   * @evidence contracts/common.md#meaningful-documentation The native comment states terminal rejection and repeated-call behavior, following the documentation skill's ownership guidance.
   * @evidence contracts/portability.md#os-neutral-implementation Owned stream EOF and forced signaling use Node's supported APIs without shell or POSIX process-tree commands.
   * @evidence contracts/performance.md#efficient-algorithms Retirement visits each outstanding request once and releases the queue in linear time rather than repeatedly shifting all remaining entries.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal ends the owner and produces no computation that another request may reuse.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources Disposal clears pending callbacks and requests stdin EOF while preserving output until actual close or a failed join timer. Failed join destroys/unrefs owned transport and removes request listeners without proving child/descendant termination; timer delivery depends on the event loop, and the client object can still retain its ChildProcess.
   */
  public dispose(): void {
    if (this.failure === undefined)
      this.stoppedBusy = this.pending.length > this.pendingHead;
    this.fail(new Error("ttsc: resident check host disposed"));
  }

  /**
   * End the request stream and await the owned child's actual close event. A
   * forced, signalled or nonzero exit rejects; repeated calls share
   * retirement.
   *
   * Two ends belong to an ordinary stop and succeed (samchon/ttsc#2311). A host
   * in the middle of a check cannot read the end of its input, so the forced
   * termination of a host that still owed a reply is the designed stop. A
   * terminal sends its interrupt, and the hangup of its own end, to the whole
   * process group, so a host can end by `SIGINT` or `SIGHUP` before it is
   * asked. Windows reports that end as an exit code, without a signal. Both
   * still require the actual close event.
   *
   * @evidence contracts/common.md#principled-implementation EOF is sent on the owned input and success requires the child's actual close, with status zero unless the stop itself ended a busy or interrupted child; a successful kill request alone never suffices.
   * @evidence contracts/common.md#clear-and-simple-design Retirement and join are shared with dispose; this awaitable boundary adds exit validation for callers that must release process ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unjoined termination, a forced idle child, another signal and a nonzero status remain failures rather than fabricated graceful completion.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the child-close authority, success condition and repeated-call behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Native stdin EOF and child close events work through Node's process API; only the exit of a child that still owed a reply may come from forced signalling.
   * @evidence contracts/performance.md#efficient-algorithms Closing performs one retirement traversal and constant-time exit validation; no polling population grows over the lifetime.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated closes reuse the single actual-exit promise but never reuse an earlier process's exit as proof for another child.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Actual close clears termination timers. A failed event-loop-scheduled join deadline destroys/unrefs transport and removes request listeners while retaining terminal failure; unref releases event-loop liveness, not the client object's ChildProcess reference or proof of physical child/descendant termination.
   */
  public async close(): Promise<void> {
    this.dispose();
    await this.exited;
    // A kill request can race with a natural exit. Actual zero-status close
    // remains graceful even when the request reached an already exiting child.
    if (this.forced && this.child.signalCode === "SIGKILL") {
      if (this.stoppedBusy) return;
      throw new Error("ttsc: resident check host required forced termination");
    }
    if (
      this.child.signalCode === "SIGINT" ||
      this.child.signalCode === "SIGHUP" ||
      (this.platform === "win32" &&
        this.child.exitCode === STATUS_CONTROL_C_EXIT)
    )
      return;
    if (this.child.exitCode !== 0 || this.child.signalCode !== null)
      throw this.exitError();
  }

  /**
   * Await actual retirement before a transport-failure fallback starts. A known
   * failed child may be replaced; an unjoined child may not.
   *
   * @evidence contracts/common.md#principled-implementation A replacement can start only after the original child's close event releases its native ownership.
   * @evidence contracts/common.md#clear-and-simple-design The transport owner exposes joining separately from graceful status validation for the supported recovery policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An elapsed deadline rejects instead of treating a still-live process as retired.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes recovery's known failed exit from shutdown's graceful success requirement.
   * @evidence contracts/portability.md#os-neutral-implementation The actual close event, rather than a signal result or native PID spelling, establishes retirement on each platform.
   * @evidence contracts/performance.md#efficient-algorithms This accessor returns the existing promise without adding a child listener or polling filesystem/process state; subscriber work belongs to the caller.
   * @evidence contracts/performance.md#reuse-equivalent-work Every waiter shares this child's terminal event; a replacement always owns a new promise.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Waiters share actual close or, after retirement begins, its event-loop-scheduled failed join deadline. Waiting alone starts no termination timer; a live unretired child can remain pending without a deadline, and an unjoined owner remains failure.
   */
  public waitForExit(): Promise<void> {
    return this.exited;
  }

  private rejectExit: ((error: Error) => void) | undefined;

  private onLine(line: string): void {
    if (this.failure !== undefined || line.trim().length === 0) return;
    const pending = this.pending[this.pendingHead];
    if (pending === undefined) {
      this.fail(
        new Error("ttsc: resident check host sent an unsolicited reply"),
      );
      return;
    }
    const result = parseResidentCheckResult(line);
    if (result === undefined) {
      const error = new Error(
        `ttsc: resident check host sent a malformed reply: ${echoLine(line)}`,
      );
      this.settle(pending, error);
      this.fail(error);
      return;
    }
    this.settle(pending, result);
  }

  private settle(pending: PendingRequest, result: Error | HostResult): void {
    if (pending.settled) return;
    pending.settled = true;
    if (this.pending[this.pendingHead] === pending) {
      this.pending[this.pendingHead++] = undefined;
      if (this.pendingHead * 2 >= this.pending.length) {
        this.pending.splice(0, this.pendingHead);
        this.pendingHead = 0;
      }
    }
    if (result instanceof Error) pending.reject(result);
    else pending.resolve(result);
  }

  private fail(error: Error): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    const pending = this.pending.splice(0);
    this.pendingHead = 0;
    for (const request of pending) {
      if (request !== undefined) this.settle(request, error);
    }
    // Retirement has already rejected every reply slot. Drain raw output rather
    // than assembling unbounded JSON lines while shutdown timers are active.
    this.reader.close();
    this.child.stdout?.resume();
    this.terminate();
  }

  private terminate(): void {
    if (this.closing) return;
    this.closing = true;
    const stdin = this.child.stdin;
    if (stdin !== null && !stdin.destroyed) {
      try {
        // EOF cannot reach the child until the owned writable pipe finishes,
        // so the child's grace starts there. A host that owes a reply may not
        // read its input, and its forced end is an ordinary stop. Any other
        // host gets its EOF from the closed pipe, also if only a blocked loop
        // kept the pipe from finishing.
        this.flushDeadline = setTimeout(() => {
          if (this.stoppedBusy) return this.forceTerminationAndJoin();
          stdin.destroy();
          this.startTerminationGrace();
        }, this.grace);
        stdin.end(() => this.startTerminationGrace());
        return;
      } catch {
        stdin.destroy();
      }
    }
    this.startTerminationGrace();
  }

  private startTerminationGrace(): void {
    clearTimeout(this.flushDeadline);
    // Keep output readable until actual close: destroying inherited pipes would
    // conceal a descendant that still owns them and falsely authorize reuse.
    if (
      this.didClose ||
      this.terminationTimer !== undefined ||
      this.terminationDeadline !== undefined
    )
      return;
    // The child has its EOF. Once it has ended, a kill changes nothing: Unix
    // keeps its status until the loop collects it, and Windows refuses the kill
    // (`uv__kill` in libuv's `src/win/process.c`).
    this.terminationTimer = setTimeout(
      () => this.forceTerminationAndJoin(),
      this.grace,
    );
  }

  /**
   * Run `action` once this loop has delivered an end of the child that is ready
   * now. Steady output of whoever holds the pipes cannot postpone it.
   *
   * A message between two ports passes through the queue of the loop. No number
   * of turns could stand for it, since one turn may take only a part of that
   * queue. On Windows the exit of a child, the end of its pipes and the message
   * wait in one completion port, first in first out (`src/win/async.c`,
   * `process.c` and `pipe.c` of libuv, read in Node 22.15.0). On Unix one poll
   * takes every ready descriptor, up to 1,024 (`src/unix/linux.c`).
   *
   * An end takes two steps: the exit with the remaining output, then the end of
   * the pipes, which closes them. On Unix a message may come before the other
   * events of its own poll, so the third one follows both steps.
   */
  private afterDelivery(action: () => void): void {
    const { port1, port2 } = new MessageChannel();
    let messages = 3;
    for (const port of [port1, port2])
      port.on("message", () => {
        if (--messages > 0) return port.postMessage(undefined);
        port.close();
        action();
      });
    port1.postMessage(undefined);
  }

  private forceTerminationAndJoin(): void {
    if (this.didClose || this.terminationDeadline !== undefined) return;
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.forced = true;
      try {
        this.child.kill("SIGKILL");
      } catch {
        // The deadline still requires actual close, even if kill fails.
      }
    }
    this.terminationDeadline = setTimeout(
      () => this.afterDelivery(() => this.giveUpJoin()),
      this.grace,
    );
  }

  private giveUpJoin(): void {
    if (this.didClose) return;
    this.rejectExit?.(
      new Error("ttsc: resident check host did not close after termination"),
    );
    // Reject first: destroying inherited pipes can cause Node's close event,
    // but releasing our handles cannot prove a graceful physical join.
    this.releaseTransport?.();
    this.releaseTransport = undefined;
  }

  private static ignoreTransportError(): void {}

  private exitError(): Error {
    const detail = this.stderr.trim();
    if (detail.length !== 0) return new Error(detail);
    const signal =
      this.child.signalCode === null ? "" : `, signal ${this.child.signalCode}`;
    return new Error(
      `ttsc: resident check host exited (code ${
        this.child.exitCode ?? "null"
      }${signal})`,
    );
  }
}

const STDERR_TAIL_LIMIT = 64 * 1024;

const REPLY_ECHO_LIMIT = 200;

const TERMINATION_GRACE_MS = 1_000;

/**
 * One validated reply. `programFilesHeld` tells the client about the file list
 * it holds: true stands for a list equal to the last one, false reports a list
 * nobody can use, which ends the held one.
 */
type HostResult = ResidentCheckResult & { programFilesHeld?: boolean };

type PendingRequest = {
  reject(reason: Error): void;
  resolve(result: HostResult): void;
  settled: boolean;
};

function parseResidentCheckResult(line: string): HostResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    typeof value.status !== "number" ||
    !Number.isInteger(value.status)
  ) {
    return undefined;
  }
  if (typeof value.stdout !== "string" || typeof value.stderr !== "string") {
    return undefined;
  }
  const telemetry = value.telemetry;
  if (
    !isRecord(telemetry) ||
    typeof telemetry.pid !== "number" ||
    !Number.isSafeInteger(telemetry.pid) ||
    typeof telemetry.programLoads !== "number" ||
    !Number.isSafeInteger(telemetry.programLoads) ||
    typeof telemetry.programUpdates !== "number" ||
    !Number.isSafeInteger(telemetry.programUpdates) ||
    typeof telemetry.reused !== "boolean"
  ) {
    return undefined;
  }
  // Optional: the resident Program's files, as absolute native paths or the
  // compiler's bundled default-library names. The session maps the latter to
  // the selected compiler's own files. Without a list, or with anything else,
  // the topology lists the project itself, unless the client still holds the
  // host's last list. A host whose list was refused believes it is held, so the
  // client must learn of it.
  const programFilesHeld =
    value.programFilesUnchanged === true
      ? true
      : value.programFiles === undefined
        ? undefined
        : false;
  const programFiles =
    Array.isArray(value.programFiles) &&
    value.programFiles.length !== 0 &&
    value.programFiles.every(
      (file) =>
        typeof file === "string" &&
        (path.isAbsolute(file) || file.startsWith(BUNDLED_LIBRARY_PREFIX)),
    )
      ? (value.programFiles as string[]).map((file) =>
          file.startsWith(BUNDLED_LIBRARY_PREFIX) ? file : path.resolve(file),
        )
      : undefined;
  // Workspace ownership a --workspace-projects host decided for this request.
  // A malformed report is a protocol failure, like a malformed status.
  let workspace: ReturnType<typeof parseWorkspaceCheckConfigs>;
  try {
    workspace = parseWorkspaceCheckConfigs(
      value.workspaceConfigs,
      value.workspaceOwner,
      value.workspaceInputs,
    );
  } catch {
    return undefined;
  }
  // What the linked plugins read for this request (#2429).
  const inputs = parseHostInputs(value.hostInputs, value.hostInputHashes);
  if (inputs === undefined) return undefined;
  // A complete Program report needs no independent recovery check (#1869).
  const reported =
    value.typeScriptDiagnosticsReported === true
      ? { typeScriptDiagnosticsReported: true as const }
      : {};
  return {
    diagnostics: [],
    ...(value.declined === true ? { declined: true as const } : {}),
    ...(value.membership === "moved" ||
    value.membership === "same" ||
    value.membership === "unknown"
      ? { membership: value.membership }
      : {}),
    ...(programFiles !== undefined
      ? { programFiles }
      : programFilesHeld === undefined
        ? {}
        : { programFilesHeld }),
    ...workspace,
    ...inputs,
    ...reported,
    status: value.status,
    stderr: value.stderr,
    stdout: value.stdout,
    telemetry: {
      pid: telemetry.pid,
      programLoads: telemetry.programLoads,
      programUpdates: telemetry.programUpdates,
      reused: telemetry.reused,
    },
  };
}

/**
 * The files a host's plugins read with what each held, nothing from a host that
 * reports none, or undefined for a malformed report.
 */
function parseHostInputs(
  files: unknown,
  hashes: unknown,
):
  | {
      hostInputs?: string[];
      hostInputHashes?: Record<string, string | null>;
    }
  | undefined {
  if (files === undefined && hashes === undefined) return {};
  if (
    !Array.isArray(files) ||
    !files.every((file) => typeof file === "string" && path.isAbsolute(file)) ||
    (hashes !== undefined && !isRecord(hashes))
  )
    return undefined;
  const hostInputHashes: Record<string, string | null> = {};
  for (const [file, hash] of Object.entries(hashes ?? {})) {
    if (hash !== null && typeof hash !== "string") return undefined;
    hostInputHashes[path.resolve(file)] = hash;
  }
  return {
    hostInputs: (files as string[]).map((file) => path.resolve(file)),
    hostInputHashes,
  };
}

/** The exit code of a Windows process a control event of its console ended. */
const STATUS_CONTROL_C_EXIT = 0xc000013a;

/** How a Go host names a default library it read from the compiler bundle. */
const BUNDLED_LIBRARY_PREFIX = "bundled:///libs/";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function echoLine(line: string): string {
  const trimmed = line.trim();
  return JSON.stringify(
    trimmed.length <= REPLY_ECHO_LIMIT
      ? trimmed
      : `${trimmed.slice(0, REPLY_ECHO_LIMIT)}…`,
  );
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
