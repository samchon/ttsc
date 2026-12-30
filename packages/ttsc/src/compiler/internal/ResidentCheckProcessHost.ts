import path from "node:path";
import { type MessagePort, parentPort } from "node:worker_threads";

import { E2ETrace } from "../../internal/E2ETrace";
import { HostProcessStart } from "../../system/process/HostProcessStart";
import { LineHost } from "../../system/process/LineHost";
import { LineRequests } from "../../system/process/LineRequests";
import type { StartHostProcess } from "../../system/process/StartHostProcess";
import { StartedChild } from "../../system/process/StartedChild";
import type { ResidentCheckProcessOptions } from "./ResidentCheckProcessOptions";
import type { ResidentCheckProcessProtocol } from "./ResidentCheckProcessProtocol";
import { parseHostWitnesses } from "./parseHostWitnesses";
import { parseWorkspaceCheckConfigs } from "./parseWorkspaceCheckConfigs";

/**
 * Worker-owned FIFO JSON-line transport for a resident compiler or plugin.
 *
 * A watch session serializes cycles, but the client still queues replies so a
 * caller cannot accidentally pair a late response with the next request. Any
 * framing failure retires the process; the launcher can fall back to an
 * ordinary one-shot command after joining the original child. An unjoined child
 * cannot authorize that replacement.
 *
 * The caller owns disposal. Requests have no deadline, and outstanding request
 * count and reply-line size are not capped; a slow live check remains pending.
 * This loop owns the child independently of launcher callbacks. `LineHost`
 * tells the cause of a loss and ends the child in its steps, one second each.
 * An end it cannot prove keeps joining failed. It neither kills unrelated
 * descendants nor certifies their termination. A forced or unjoined process is
 * not a graceful shutdown. Synchronous blocking of this loop can postpone the
 * steps.
 *
 * A plugin can name every Program file for every edit. The worker compares
 * those lists in the host's spelling and sends `programFilesHeld` for an equal
 * list, saving path resolution and copying (#2903).
 *
 * The plain compiler compares its own lists (#3531). Its worker forwards each
 * full list without keeping a copy. Both kinds of host can confirm the client's
 * list with a marker. A release ends the list even if the host names files in
 * its final reply for that project.
 *
 * @evidence contracts/common.md#principled-implementation One positional reply consumes one queued cycle. Invalid framing or shape retires the stream. Conflicting hashes leave their input declared without reusable evidence.
 * @evidence contracts/common.md#clear-and-simple-design LineHost owns lines, loss and shutdown, and LineRequests the order of replies. What a check reply means and which end is an ordinary stop is decided here, apart from the watch coordinator's fallback.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Protocol validation uses the declared reply fields, and transport failure is rejection rather than a fabricated successful check or a consumer-specific recovery.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain FIFO ownership, retirement, caller disposal and the absence of request bounds, following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Node spawns the supplied native executable with an argv array and pipe streams, without shell quoting; cwd and environment retain caller-provided native semantics.
 * @evidence contracts/performance.md#efficient-algorithms Pairing a reply costs constant work on average, and parsing visits its bytes once. Full lists require validation and path resolution unless an ordered plugin comparison saves resolution. Markers visit no paths. Native spawn, check execution and shutdown completion remain delegated and event-loop scheduled.
 * @evidence contracts/performance.md#reuse-equivalent-work One child serves FIFO requests until retirement. Each request can update the Program. A host marker or an ordered match with the last plugin list for that project lets the client reuse its resolved array.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only plugin workers retain a comparison list per project until replacement, withdrawal, release or retirement. A settled request is released. Retirement clears the queue and closes the LineHost, which releases the child's pipes and timers. Request count and line bytes have no fixed cap.
 */
export class ResidentCheckProcessHost {
  private readonly host: LineHost;
  private readonly requests = new LineRequests<Asked, HostResult>();
  /** Last full lists by project, only for hosts that can repeat them. */
  private readonly listed?: Map<string, readonly string[]>;
  /** The end of the host. It settles only after the host was lost or disposed. */
  private readonly retired: Promise<LineHost.Retired>;
  private settleRetired!: (retired: Promise<LineHost.Retired>) => void;
  /** Whether a reply was still owed when the caller asked for the stop. */
  private stoppedBusy = false;

  public constructor(
    options: ResidentCheckProcessOptions,
    start: StartHostProcess,
    grace?: number,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    if (options.programFilesUnchanged !== true) this.listed = new Map();
    const nativeArgs = [...options.args];
    const trace = E2ETrace.begin(
      options.binary,
      nativeArgs,
      options,
      "resident-check",
    );
    this.retired = new Promise((resolve) => (this.settleRetired = resolve));
    // Disposal returns no promise, so nobody may be there for a failed join.
    void this.retired.catch(() => undefined);
    this.host = new LineHost({
      child: StartedChild.start(() => {
        const child = start(options.binary, nativeArgs, {
          cwd: options.cwd,
          env: options.env,
          windowsHide: true,
        });
        E2ETrace.asynchronous(trace, child);
        return child;
      }),
      failed: (error) => this.fail(error),
      graceMs: grace,
      line: (line) => this.read(line),
      name: "ttsc: resident check host",
      stderr: "tail",
    });
  }

  /**
   * Write one caller-serialized JSON line and wait for its reply.
   *
   * Replies are paired with requests in FIFO order. A request made after the
   * process failed, or whose line cannot be written, rejects with the failure
   * that retired the process, so the caller can fall back to a one-shot check
   * for that cycle.
   *
   * The client serializes before crossing the worker boundary. A closed input
   * retires the host as soon as its cause is known, and every open call rejects
   * with that cause.
   *
   * @param line The serialized request without a line end.
   * @param project What the client keeps the reply's file list under.
   * @param release Whether the reply ends that project's list.
   * @evidence contracts/common.md#principled-implementation The caller supplies one serialized line, and each successfully enqueued call keeps its own FIFO slot until a validated reply or shared retirement settles it.
   * @evidence contracts/common.md#clear-and-simple-design The request takes its place and its line is written. A failed write arrives as the loss of the host, like every other one.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A closed pipe retires all pending requests rather than treating the host as healthy with one exceptional caller.
   * @evidence contracts/common.md#meaningful-documentation Separate paragraphs document serialized input, reply ordering, rejection scope and closed-input effects, applying the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation JSON lines pass native change paths as data over Node's stdin stream, without constructing a shell command or converting native separators.
   * @evidence contracts/performance.md#efficient-algorithms Writing visits serialized input bytes; enqueueing and settlement have amortized constant queue work plus reply parsing. Native check work is delegated rather than bounded by transport cost.
   * @evidence contracts/performance.md#reuse-equivalent-work Each cycle is sent to the existing fixed-configuration Program owner; changes are effectful transitions and are not coalesced merely because request values match.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The transport retains one resolver pair and its queued line per outstanding call until reply or retirement; live requests wait without an implicit timeout or population limit.
   */
  public request(
    line: string,
    project: string = "",
    release: boolean = false,
  ): Promise<HostResult> {
    const reply = this.requests.add({ project, release });
    this.host.write(line);
    return reply;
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
   * @evidence contracts/performance.md#bound-retention-and-release-resources Disposal releases the pending requests at once and closes the LineHost, whose steps are limited in time and release the pipes also when no end is proven.
   */
  public dispose(): void {
    if (this.requests.failure === undefined)
      this.stoppedBusy = this.requests.size !== 0;
    this.fail(new Error("ttsc: resident check host disposed"));
  }

  /**
   * End the request stream and await the owned child's actual close event. A
   * forced, signalled or nonzero exit rejects, and so does a host that the
   * system refused to start. Repeated calls share retirement.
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
   * @evidence contracts/performance.md#bound-retention-and-release-resources Both outcomes of the LineHost release its timers, listeners and pipes. An end that was not proven stays a failure.
   */
  public async close(): Promise<void> {
    this.dispose();
    const { code, error, forced, signal } = await this.retired;
    // A kill request can race with a natural exit. Actual zero-status close
    // remains graceful even when the request reached an already exiting child.
    if (forced && signal === "SIGKILL") {
      if (this.stoppedBusy) return;
      throw new Error("ttsc: resident check host required forced termination");
    }
    if (
      signal === "SIGINT" ||
      signal === "SIGHUP" ||
      (this.platform === "win32" && code === STATUS_CONTROL_C_EXIT)
    )
      return;
    if (code === 0 && signal === null) return;
    // A host that never started has no exit, but the system's error.
    throw code === null && signal === null && error !== undefined
      ? error
      : this.host.reason();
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
   * @evidence contracts/performance.md#efficient-algorithms This accessor awaits the existing promise without adding a child listener or polling filesystem/process state; subscriber work belongs to the caller.
   * @evidence contracts/performance.md#reuse-equivalent-work Every waiter shares this child's terminal event; a replacement always owns a new promise.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Waiters share actual close or, after retirement begins, its event-loop-scheduled failed join deadline. Waiting alone starts no termination timer; a live unretired child can remain pending without a deadline, and an unjoined owner remains failure.
   */
  public async waitForExit(): Promise<void> {
    await this.retired;
  }

  /**
   * Own the host that the first command on `port` names, until it has ended.
   *
   * The port closes after the receipt of the host's end. A port retired before
   * it named a host owned no child, so it closes without a receipt. A port that
   * its other side closes retires the host.
   *
   * @param port The client's end of the protocol.
   * @param start Start the host's process.
   * @evidence contracts/common.md#principled-implementation The receipt follows the host's actual close, and a port without a host has nothing to certify.
   * @evidence contracts/common.md#clear-and-simple-design One handler maps each command to the host's own operation; the thread entry only supplies its port and start operation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Joining and strict status are reported apart. A host that the system refused to start gives its error to every request and to the receipt.
   * @evidence contracts/common.md#meaningful-documentation Native prose states when the port closes, with and without a host.
   * @evidence contracts/portability.md#os-neutral-implementation Messages carry the commands; the start operation and the host deal with the platform.
   * @evidence contracts/performance.md#efficient-algorithms Each command costs constant work beside the host's own.
   * @evidence contracts/performance.md#reuse-equivalent-work One host answers every request of its port.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Closing the port releases its listeners and, with them, the thread.
   */
  public static serve(
    port: Pick<MessagePort, "close" | "on" | "postMessage">,
    start: StartHostProcess,
  ): void {
    const reply = (message: ResidentCheckProcessProtocol.Reply): void =>
      port.postMessage(message);
    let host: ResidentCheckProcessHost | undefined;
    port.on("message", (command: ResidentCheckProcessProtocol.Command) => {
      if (command.kind === "start") {
        const started = new ResidentCheckProcessHost(command.options, start);
        host = started;
        void started.waitForExit().then(
          async () => {
            let closeError: Error | undefined;
            try {
              await started.close();
            } catch (error) {
              closeError = asError(error);
            }
            reply({ kind: "terminal", closeError });
            port.close();
          },
          (joinError: Error) => {
            reply({ kind: "terminal", joinError, closeError: joinError });
            port.close();
          },
        );
      } else if (command.kind === "retire") {
        if (host === undefined) port.close();
        else host.dispose();
      } else {
        const { id, line, project, release } = command;
        void host!.request(line, project, release).then(
          (result) => reply({ kind: "result", id, result }),
          (error: Error) => reply({ kind: "error", id, error }),
        );
      }
    });
    port.on("close", () => host?.dispose());
  }

  /**
   * Give one line to the request it answers. A line that is no reply, or that
   * nobody asked for, leaves no place certain and ends the host.
   */
  private read(line: string): void {
    if (line.trim().length === 0) return;
    const asked = this.requests.current;
    if (asked === undefined) {
      this.fail(
        new Error("ttsc: resident check host sent an unsolicited reply"),
      );
      return;
    }
    const result = parseResidentCheckResult(line);
    if (result === undefined)
      this.fail(
        new Error(
          `ttsc: resident check host sent a malformed reply: ${echoLine(line)}`,
        ),
      );
    else this.requests.answer(this.nameFilesOnce(asked, result));
  }

  /** Resolve a full list unless the worker can confirm the client's copy. */
  private nameFilesOnce(
    { project, release }: Asked,
    result: HostResult,
  ): HostResult {
    // This is the owner's freshly decoded reply. A release has no
    // membership to publish, even if a plugin reports one (#3438).
    if (release) {
      this.listed?.delete(project);
      delete result.programFiles;
      delete result.programFilesHeld;
      return result;
    }
    if (result.programFiles === undefined) {
      if (result.programFilesHeld === false) this.listed?.delete(project);
      return result;
    }
    const { programFiles, ...rest } = result;
    const last = this.listed?.get(project);
    if (
      last?.length === programFiles.length &&
      last.every((file, index) => file === programFiles[index])
    )
      return { ...rest, programFilesHeld: true };
    this.listed?.set(project, programFiles);
    return {
      ...rest,
      programFiles: programFiles.map((file) =>
        file.startsWith(BUNDLED_LIBRARY_PREFIX) ? file : path.resolve(file),
      ),
    };
  }

  private fail(error: Error): void {
    if (!this.requests.retire(error)) return;
    this.listed?.clear();
    this.settleRetired(this.host.close());
  }
}

const REPLY_ECHO_LIMIT = 200;

type HostResult = Extract<
  ResidentCheckProcessProtocol.Reply,
  { kind: "result" }
>["result"];

/** What a reply is read with. */
interface Asked {
  project: string;
  release: boolean;
}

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
  // Optional: the resident Program's files, as absolute paths in the host's own
  // spelling or the compiler's bundled default-library names. `nameFilesOnce`
  // makes the former native, and the session maps the latter to
  // the selected compiler's own files. Without a list, or with anything else,
  // the topology lists the project itself, unless the client still holds the
  // host's last list. A host whose list was refused believes it is held, so the
  // client must learn of it.
  // Only an absent list can refer to the previous one. A supplied list
  // either passes validation below or invalidates the old list (#3438).
  const programFilesHeld =
    value.programFiles !== undefined
      ? false
      : value.programFilesUnchanged === true
        ? true
        : undefined;
  const programFiles =
    Array.isArray(value.programFiles) &&
    value.programFiles.length !== 0 &&
    value.programFiles.every(
      (file) =>
        typeof file === "string" &&
        (path.isAbsolute(file) || file.startsWith(BUNDLED_LIBRARY_PREFIX)),
    )
      ? (value.programFiles as string[])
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
    ...(value.answersCandidates === true
      ? { answersCandidates: true as const }
      : {}),
    ...(value.answersLookups === true ? { answersLookups: true as const } : {}),
    ...(value.declined === true ? { declined: true as const } : {}),
    ...(isRecord(value.lookups) &&
    isTextList(value.lookups.files) &&
    isTextList(value.lookups.lines)
      ? { lookups: { files: value.lookups.files, lines: value.lookups.lines } }
      : {}),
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
    !files.every((file) => typeof file === "string" && path.isAbsolute(file))
  )
    return undefined;
  const witnesses = parseHostWitnesses(hashes, "hash");
  if (witnesses.malformed) return undefined;
  return {
    hostInputs: (files as string[]).map((file) => path.resolve(file)),
    hostInputHashes: witnesses.values ?? {},
  };
}

/** The exit code of a Windows process a control event of its console ended. */
const STATUS_CONTROL_C_EXIT = 0xc000013a;

/** How a Go host names a default library it read from the compiler bundle. */
const BUNDLED_LIBRARY_PREFIX = "bundled:///libs/";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTextList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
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

// Every retirement observation stays on this loop. Moving only timers to a
// worker would still let a parent-side verdict overtake pending exit and pipe
// events, and treating worker exit as child close would lose descendant safety.
if (parentPort !== null)
  ResidentCheckProcessHost.serve(
    parentPort,
    HostProcessStart.alone(HostProcessStart.lock),
  );
