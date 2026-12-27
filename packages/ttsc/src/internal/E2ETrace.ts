import type {
  ChildProcess,
  SpawnSyncOptions,
  SpawnSyncReturns,
} from "node:child_process";
import crypto from "node:crypto";
import { errorMonitor } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { appendTraceRow } from "./appendTraceRow";

/**
 * Private opt-in observations of maintained process primitives and separately
 * classified runtime source preparation inputs, watch-shutdown phases and
 * computed capability cache gates.
 *
 * TTSC_E2E_TRACE selects coordinator-owned scratch. Each writer owns one JSONL
 * and its raw returned-buffer payloads. Returned strings are recorded as text,
 * without claiming their encoding reconstructs original process bytes. Missing
 * or invalid evidence is a measurement failure, never permission to change a
 * product result. Times are call bounds; a synchronous return does not reveal
 * an exact OS start time or descendant close. No trace output is written to
 * product streams.
 *
 * @evidence contracts/common.md#principled-implementation Actual primitive call bounds and returned PID/status/signal/error/output remain separate from source-preparation inputs and caller-observed shutdown phases; failed admission or sink writes do not synthesize success or replace product results.
 * @evidence contracts/common.md#clear-and-simple-design A private token connects one attempt and returned result to the writer it was opened under; per-root writer state owns serialization, payload budget and append-close IO.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The helper neither patches child_process nor infers launches from wrapper call counts; no tests/utils or public product API is introduced.
 * @evidence contracts/common.md#meaningful-documentation Native prose separates observation from lifecycle ownership and documents opt-in failure and time-bound limitations.
 * @evidence contracts/portability.md#os-neutral-implementation Native Node path and filesystem APIs admit an absolute scratch root; argv/cwd retain selected representations and returned PID/signal are native observations, not shell syntax or OS defaults.
 * @evidence contracts/performance.md#efficient-algorithms Each event serializes its actual metadata and returned payload bytes. JSON encoding and string-to-byte conversion temporarily precede budget admission; encoded metadata and payload IO scale with those inputs and add synchronous latency.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each primitive invocation has independent effects; matching command/argv cannot share its observation as a new execution.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One writer per selected root retains its root/nonce/counters while that root stays selected; a newly selected root replaces it, and tokens keep only their own writer reachable. Each sink write closes in finally; payloads are capped at 64MiB each and writer output at 256MiB including reserved integrity metadata. Coordinator owns scratch reclamation and writer/child settlement; IO failure can leave partial files and missing evidence.
 */
export namespace E2ETrace {
  /**
   * Observe one runtime cleanup without repeating ownership or filesystem work.
   *
   * The returned observer shares an invocation across actual lock, ownership,
   * removal and failure phases. It records caller-computed values only.
   * Disabled tracing allocates no writer; observer errors never replace cleanup
   * results.
   *
   * @evidence contracts/common.md#principled-implementation One token binds the caller's actual cleanup phases and computed classification; an event does not establish an unobserved owner incarnation or successful deletion.
   * @evidence contracts/common.md#clear-and-simple-design A private optional callback reuses the existing writer, metadata schema and error absorption; owner observations preserve the existing scan's values without changing its policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No ownership scan, liveness probe, file observation, policy decision or retry is performed by tracing.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes computed phases from OS ownership proof and documents disabled and failed-sink behavior.
   * @evidence contracts/portability.md#os-neutral-implementation The caller's native directory coordinates and error code are recorded without path rewriting, shell commands or OS-name inference.
   * @evidence contracts/performance.md#efficient-algorithms Enabled metadata encoding and synchronous sink IO scale with actual field/error text; disabled mode returns before copying argv or creating writer state.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each cleanup occurrence owns its effect and observer token; previous classifications cannot certify a later cleanup.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One callback/token lives with the cleanup call and retains no history. Existing writer budgets, append-close lifecycle and coordinator scratch ownership remain unchanged.
   */
  export function runtimeCleanup(
    directory: string,
    runtimeCacheDir: string,
    origin:
      | "ttsx-runtime-cleanup"
      | "runtime-clean-selection" = "ttsx-runtime-cleanup",
  ):
    | ((
        phase: string,
        ownership?: string,
        error?: unknown,
        ownerObservation?: {
          record: string;
          owner?: { hostname: string; pid: number };
          result: string;
          errorCode?: string;
          state?: string;
        },
      ) => void)
    | undefined {
    const selected = process.env.TTSC_E2E_TRACE;
    if (!selected) return undefined;
    try {
      const writer = admit(selected);
      if (writer === undefined) return undefined;
      const token = open(writer, {
        argv: [...process.argv],
        cwd: process.cwd(),
        lower: new Date().toISOString(),
        origin,
        argv0: null,
      });
      const record = (
        phase: string,
        ownership?: string,
        error?: unknown,
        ownerObservation?: {
          record: string;
          owner?: { hostname: string; pid: number };
          result: string;
          errorCode?: string;
          state?: string;
        },
      ): void => {
        try {
          const detail =
            error !== null && typeof error === "object"
              ? (error as Record<string, unknown>)
              : undefined;
          event(token, "runtime-cleanup", process.pid, {
            phase,
            directory,
            runtimeCacheDir,
            ownership,
            ownerObservation,
            errorName:
              detail && typeof detail.name === "string"
                ? detail.name
                : undefined,
            errorCode:
              detail && typeof detail.code === "string"
                ? detail.code
                : undefined,
            errorMessage:
              detail && typeof detail.message === "string"
                ? detail.message
                : undefined,
            origin: token.origin,
          });
        } catch {
          fail(token);
        }
      };
      record("attempt");
      return record;
    } catch {
      fail(undefined, selected);
      return undefined;
    }
  }

  /**
   * Record already-computed capability cache gates as non-process observations.
   * Disabled tracing performs no sink IO. Writer admission, budgets and failed
   * sink handling are shared with the other private observations; no gate is
   * recomputed and no product result is replaced by an observer failure.
   *
   * @evidence contracts/common.md#principled-implementation Caller-supplied gate values and actual publication branches are observations, not fabricated producer proof or process outcomes.
   * @evidence contracts/common.md#clear-and-simple-design One capability event uses the existing private writer and schema without changing capability response fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No process, hash probe, public API or environment selector is added; observer failure remains inside the trace owner.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes computed gates from product evidence and states disabled and failed-sink behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Actual Node argv, cwd and writer identity retain their native representations under the existing absolute scratch admission.
   * @evidence contracts/performance.md#efficient-algorithms Enabled metadata copying, serialization and synchronous sink IO scale with actual text sizes; disabled mode returns before those operations.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each occurrence reports its own decision and cannot substitute an earlier gate outcome.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This call retains no history or resource; the existing bounded writer owns append-close IO and coordinator-owned scratch lifetime.
   */
  export function capabilityResolution(
    phase: string,
    data: Readonly<
      Record<string, string | number | boolean | null | undefined>
    >,
  ): void {
    const selected = process.env.TTSC_E2E_TRACE;
    if (!selected) return;
    try {
      const writer = admit(selected);
      if (writer === undefined) return;
      const token = open(writer, {
        argv: [...process.argv],
        cwd: process.cwd(),
        lower: new Date().toISOString(),
        origin: "ttsc-capability-resolution",
        argv0: null,
      });
      event(token, "capability-resolution", process.pid, {
        ...data,
        phase,
        origin: token.origin,
      });
    } catch {
      fail(undefined, selected);
    }
  }

  /**
   * Record a watch-shutdown phase as a non-process observation. Callers report
   * actual promise/callback outcomes and the received stop ID; observation time
   * is not an OS exit time or proof of descendant termination. Disabled tracing
   * performs no sink IO or metadata copying. Sink failures never replace the
   * caller's promise, result, exception or protocol message.
   *
   * @evidence contracts/common.md#principled-implementation Actual caller-supplied phase metadata is recorded without treating observation as a join authority or synthesizing settlement.
   * @evidence contracts/common.md#clear-and-simple-design One non-process event uses the existing private writer, invocation schema, budget and integrity path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No promise or foreign process method is replaced; no product stream, public API, flag, configuration or test dependency is introduced.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes observed phase time and received stop ID from native lifecycle authority.
   * @evidence contracts/portability.md#os-neutral-implementation Node supplies actual writer PID, argv, cwd and UTC metadata; the existing absolute native scratch admission owns path handling.
   * @evidence contracts/performance.md#efficient-algorithms Enabled argv/metadata copying, JSON encoding and synchronous native sink IO scale with their text sizes and add latency; disabled mode returns before copying.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each phase occurrence describes a distinct caller observation; another occurrence cannot reuse an earlier outcome.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This call keeps no phase history or handle; the existing writer owns its 256MiB output limit, append-close writes and coordinator-owned scratch cleanup.
   */
  export function watchShutdown(
    phase: string,
    data: Readonly<
      Record<string, string | number | boolean | null | undefined>
    >,
  ): void {
    const selected = process.env.TTSC_E2E_TRACE;
    if (!selected) return;
    try {
      const writer = admit(selected);
      if (writer === undefined) return;
      const token = open(writer, {
        argv: [...process.argv],
        cwd: process.cwd(),
        lower: new Date().toISOString(),
        origin: "ttsc-watch-shutdown",
        argv0: null,
      });
      event(token, "watch-shutdown-phase", process.pid, {
        ...data,
        phase,
        origin: token.origin,
      });
    } catch {
      fail(undefined, selected);
    }
  }

  /**
   * Observe the actual source string before runtime preparation, not a launch.
   * UTF-16LE preserves JavaScript code units, including unpaired surrogates;
   * these bytes represent the consumed string, not original disk or emit bytes.
   * Optional served-emit coordinates report the caller's selected ownership
   * metadata, not current artifact identity or successful preparation. Disabled
   * An empty project build may instead report its actual returned failure
   * envelope; that distinct event contains no consumed source or emit claim.
   * Disabled tracing performs no sink IO or source conversion. Observer failure
   * leaves the caller's preparation and exception behavior untouched.
   *
   * @evidence contracts/common.md#principled-implementation The caller supplies its already-read source, filename and selected format; the observation precedes unchanged preparation without certifying parsing success or executable identity. An empty project emit reports only its actual returned build envelope in a distinct failed event, preserving the original fallback and exception.
   * @evidence contracts/common.md#clear-and-simple-design One non-process event and bounded raw-string payload use the existing private writer, invocation schema and integrity policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No source is reconstructed, product result replaced, syntax admitted, or launch inferred from this observation; no public product API or test dependency is introduced.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes consumed UTF-16 code units from disk bytes, process starts and preparation success.
   * @evidence contracts/portability.md#os-neutral-implementation Native filenames and selected format remain caller metadata; Node's explicit utf16le encoding preserves source code units without filesystem case or module-format guessing.
   * @evidence contracts/performance.md#efficient-algorithms Enabled source conversion and payload IO scale with twice the source code-unit count; returned build text is budget-checked and serialized by its actual size. Metadata encoding and synchronous sink IO add latency. Disabled tracing returns before conversion, and oversized source is rejected before allocation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each preparation observation concerns its actual caller input, not a shared compilation or historical execution answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This operation retains no source history or handle; the existing writer owns bounded payload writes, failure metadata and coordinator-owned scratch cleanup.
   */
  export function runtimePreparation(
    source: string,
    filename: string,
    selectedFormat: string,
    origin: string,
    emitAttribution?: {
      emittedFile?: string;
      moduleOptions: { module?: string; target?: string } | null;
      sourceFile?: string;
      selectedTsconfig?: string;
      buildScope?: string;
      /** Actual already-computed orphan cache gates or failed native write. */
      orphanCache?: {
        file?: string;
        sourceHeld?: boolean;
        expectedCompiler?: string;
        currentCompiler?: string;
        lowered?: boolean;
        cacheKeyAvailable?: boolean;
        error?: string;
      };
      nativeBuildFailure?: {
        status: number;
        stdout: string;
        stderr: string;
      };
    },
  ): void {
    const selected = process.env.TTSC_E2E_TRACE;
    if (!selected) return;
    try {
      const writer = admit(selected);
      if (writer === undefined) return;
      const token = open(writer, {
        argv: [...process.argv],
        cwd: process.cwd(),
        lower: new Date().toISOString(),
        origin,
        argv0: null,
      });
      if (emitAttribution?.nativeBuildFailure !== undefined) {
        const { nativeBuildFailure, ...coordinates } = emitAttribution;
        event(token, "runtime-source-preparation-failed", process.pid, {
          origin,
          filename,
          selectedFormat,
          emitAttribution: coordinates,
          status: nativeBuildFailure.status,
          stdout: payload(
            token,
            "runtime-build-stdout",
            nativeBuildFailure.stdout,
          ),
          stderr: payload(
            token,
            "runtime-build-stderr",
            nativeBuildFailure.stderr,
          ),
          representation: "returned-build-envelope-without-project-emit",
        });
        return;
      }
      if (source.length > PAYLOAD_LIMIT / 2) {
        integrity(token, "payload-budget-exceeded");
        return;
      }
      const sourcePayload = payload(
        token,
        "runtime-source",
        Buffer.from(source, "utf16le"),
      );
      event(token, "runtime-source-preparation", process.pid, {
        origin,
        filename,
        selectedFormat,
        source: sourcePayload,
        emitAttribution: emitAttribution ?? null,
        sourceEncoding: "utf16le",
        sourceCodeUnits: source.length,
        representation: "consumed-javascript-string",
      });
    } catch {
      fail(undefined, selected);
    }
  }

  /**
   * Observe supported child events without taking transport or kill ownership.
   * Error monitoring preserves Node's ordinary unhandled-error behavior. Close
   * releases these listeners; an unclosed child can retain them indefinitely.
   *
   * @evidence contracts/common.md#principled-implementation Actual spawn, exit and close events remain distinct; native child PID and code/signal are observations, not inferred wrapper counts or descendant joins.
   * @evidence contracts/common.md#clear-and-simple-design One token owns four observation callbacks on the actual maintained ChildProcess and removes remaining callbacks at close.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported event listeners and errorMonitor neither replace foreign methods nor convert an unhandled error into handled success; process streams are not consumed here.
   * @evidence contracts/common.md#meaningful-documentation Native prose states event ownership, error behavior and unclosed-listener retention.
   * @evidence contracts/portability.md#os-neutral-implementation Node's spawn/exit/close events and returned native PID/code/signal supply platform observations without guessed Unix state or exact OS start time.
   * @evidence contracts/performance.md#efficient-algorithms Four listener registrations and bounded event count add actual metadata/error-byte serialization and native sink IO; caller event-loop scheduling and child runtime remain delegated.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One actual child's lifecycle cannot certify an equivalent second launch.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Observation callbacks retain the token/child until actual close and then remove remaining listeners. No deadline or child termination is introduced; a caller's release of event-loop reference does not prove close.
   */
  export function asynchronous(
    token: Token | undefined,
    child: ChildProcess,
  ): void {
    if (token === undefined || writers.get(token)?.failed !== false) return;
    const upper = new Date().toISOString();
    const observe = (kind: string, data: Record<string, unknown>) => {
      try {
        event(token, kind, child.pid ?? null, data, upper);
      } catch {
        fail(token);
      }
    };
    const onSpawn = () =>
      observe("process-start", { origin: token.origin, started: true });
    const onExit = (status: number | null, signal: NodeJS.Signals | null) =>
      observe("process-exit", {
        origin: token.origin,
        status,
        signal,
        exitObserved: true,
      });
    const onError = (error: Error) =>
      observe("process-result", {
        origin: token.origin,
        started: child.pid !== undefined,
        outcome: "async-error",
        error: { name: error.name, message: error.message },
      });
    const onClose = (status: number | null, signal: NodeJS.Signals | null) => {
      child.removeListener("spawn", onSpawn);
      child.removeListener("exit", onExit);
      child.removeListener(errorMonitor, onError);
      observe("process-close", { origin: token.origin, status, signal });
    };
    child.once("spawn", onSpawn);
    child.once("exit", onExit);
    child.once(errorMonitor, onError);
    child.once("close", onClose);
  }

  /**
   * Observe exactly one caller-owned synchronous primitive, preserving its
   * returned object and any thrown exception. A thrown call leaves an attempt
   * without a result, which cannot certify completed process observation.
   *
   * @evidence contracts/common.md#principled-implementation The operation is called once and its same result is returned; observer failure cannot substitute a command outcome.
   * @evidence contracts/common.md#clear-and-simple-design This boundary pairs the shared before/after observer around a maintained actual primitive.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No foreign spawn method is replaced; maintained owners supply their unchanged actual call rather than reconstructed source.
   * @evidence contracts/common.md#meaningful-documentation Native prose states result identity, exception preservation and incomplete-attempt scope.
   * @evidence contracts/portability.md#os-neutral-implementation Selected native command/argv/cwd accompany the actual returned Node PID/status/signal; the observer does not reinterpret the platform.
   * @evidence contracts/performance.md#efficient-algorithms One primitive call delegates observer metadata/output-byte and native IO cost before returning; no retries or output traversals beyond the trace sink are added here.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work An independent effectful primitive call cannot be replaced with a matching historical result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The actual call owner retains process/output authority; the namespace sink owns trace-file writes and coordinator cleanup.
   */
  export function synchronous<Result extends SpawnSyncReturns<string | Buffer>>(
    command: string,
    args: readonly string[],
    options: Pick<SpawnSyncOptions, "cwd" | "argv0">,
    origin: string,
    operation: () => Result,
    coordinatorRoot = process.env.TTSC_E2E_TRACE,
  ): Result {
    const token = begin(command, args, options, origin, coordinatorRoot);
    const returned = operation();
    result(token, returned);
    return returned;
  }

  /**
   * Observation metadata, not a process handle or execution authority.
   *
   * @evidence contracts/common.md#principled-implementation One invocation identity pairs selected arguments with honest before/after call bounds; no PID is claimed before native return.
   * @evidence contracts/common.md#clear-and-simple-design A token holds only invocation metadata while module state owns the sink.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Fields do not substitute for a ChildProcess or certify start/close.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes observation metadata from execution ownership.
   * @evidence contracts/portability.md#os-neutral-implementation Command/argv and optional cwd retain the native spawn inputs; inherited cwd is represented separately from explicit selection.
   * @evidenceExclude contracts/performance.md#efficient-algorithms This token declares fields, not the observer algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This value coordinates no equivalent execution reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This value owns no process or file handle; writer and caller own their lifetimes.
   */
  export interface Token {
    /** Writer-local ordinal; writer pid and nonce complete its identity. */
    invocation: string;

    /**
     * Selected process inputs, or actual writer argv for a non-process
     * observation.
     */
    argv: string[];

    /** Explicit cwd representation, or null for inherited cwd intent. */
    cwd: string | null;

    /** UTC bound before the owning primitive or non-process observation. */
    lower: string;

    /** Maintained observation owner, not an inferred child phase. */
    origin: string;

    /** Explicit argv[0] override, or null for the primitive's default. */
    argv0: string | null;
  }

  /**
   * Observe before one actual synchronous primitive, with disabled sink IO
   * zero. The generated private broker can pass the same coordinator root
   * through its internal arguments without changing the target's supplied
   * environment.
   *
   * @evidence contracts/common.md#principled-implementation Empty opt-in returns undefined before sink work; native call execution remains entirely with the caller.
   * @evidence contracts/common.md#clear-and-simple-design Admission and one attempt event return a small token for the same call.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Observation failures return no token rather than changing command execution or printing to its streams.
   * @evidence contracts/common.md#meaningful-documentation Purpose and timing are explicit in native prose and token fields.
   * @evidence contracts/portability.md#os-neutral-implementation Node validates an absolute coordinator root; cwd preserves supplied path/URL spelling or records inherited intent.
   * @evidence contracts/performance.md#efficient-algorithms Argument copying and cwd text plus delegated sink encoding/native IO scale with input bytes; disabled mode returns before copying.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This observes an independent effectful call, not a reusable completed computation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned metadata token owns no handle; namespace writer and actual spawn owner control resource lifetimes.
   */
  export function begin(
    command: string,
    args: readonly string[],
    options: Pick<SpawnSyncOptions, "cwd" | "argv0">,
    origin: string,
    coordinatorRoot = process.env.TTSC_E2E_TRACE,
  ): Token | undefined {
    if (!coordinatorRoot) return undefined;
    try {
      const writer = admit(coordinatorRoot);
      if (writer === undefined) return undefined;
      const token = open(writer, {
        argv: [command, ...args],
        cwd: options.cwd === undefined ? null : String(options.cwd),
        lower: new Date().toISOString(),
        origin,
        argv0: options.argv0 ?? null,
      });
      event(token, "process-attempt", null, {
        origin,
        cwdInherited: options.cwd === undefined,
        argv0: token.argv0,
      });
      return token;
    } catch {
      fail(undefined, coordinatorRoot);
      return undefined;
    }
  }

  /**
   * Record a returned primitive result without claiming a child close event.
   * Native failures may return undefined streams; both null and undefined mean
   * absent payload, without invalidating the writer or replacing the result.
   *
   * @evidence contracts/common.md#principled-implementation Native returned PID/status/signal/error and original returned buffers/string values remain distinct from attempt metadata and product outcomes; null or undefined streams retain absent payload references, and encoded returned text is not certified original child bytes.
   * @evidence contracts/common.md#clear-and-simple-design One result event connects the token to optional raw stdout/stderr payload references.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed or missing PID is not counted as a launch, and absent output is not fabricated as empty bytes; genuine payload or sink failure still invalidates the writer without replacing the result.
   * @evidence contracts/common.md#meaningful-documentation Native prose states returned-result scope, native absent-stream meaning and absence of descendant-close proof.
   * @evidence contracts/portability.md#os-neutral-implementation Status and signal are used as returned by Node; there is no POSIX interpretation of Windows status or guessed start timestamp.
   * @evidence contracts/performance.md#efficient-algorithms Actual returned text/buffer conversion, payload writes and metadata/error serialization scale with their bytes; budget admission does not bound prior conversion allocation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every returned result belongs to its own observed call and cannot stand in for another invocation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Result observation acquires no child ownership; namespace sink closes writes and coordinator retains/reclaims files after settlement.
   */
  export function result(
    token: Token | undefined,
    returned: SpawnSyncReturns<string | Buffer>,
  ): void {
    if (token === undefined || writers.get(token)?.failed !== false) return;
    const upper = new Date().toISOString();
    try {
      const error = returned.error as NodeJS.ErrnoException | undefined;
      const stdout = payload(token, "stdout", returned.stdout);
      const stderr = payload(token, "stderr", returned.stderr);
      event(
        token,
        "process-result",
        returned.pid > 0 ? returned.pid : null,
        {
          origin: token.origin,
          started: returned.pid > 0,
          exitObserved: returned.status !== null || returned.signal !== null,
          status: returned.status,
          signal: returned.signal,
          error:
            error === undefined
              ? null
              : {
                  name: error.name,
                  message: error.message,
                  code: error.code,
                  errno: error.errno,
                  syscall: error.syscall,
                },
          stdout,
          stderr,
        },
        upper,
      );
    } catch {
      fail(token);
    }
  }
}

const WRITER_LIMIT = 256 * 1024 * 1024;
const PAYLOAD_LIMIT = 64 * 1024 * 1024;
const FAILURE_RESERVE = 1024 * 1024;
/**
 * One coordinator root's writer: its nonce, counters, budget and failure.
 * Events of a token always go to the writer the token was opened under, so a
 * root replaced mid-attempt never receives the rest of another root's attempt.
 */
interface Writer {
  readonly root: string;
  readonly instance: string;
  ordinal: number;
  sequence: number;
  bytes: number;
  published: boolean;
  failed: boolean;
}

/** The writer of the root `TTSC_E2E_TRACE` currently selects. */
let active: Writer | undefined;

/** The writer each token was opened under. */
const writers = new WeakMap<E2ETrace.Token, Writer>();

/**
 * The writer for `selected`. A process keeps one writer while its root stays
 * the same; a different root (an in-process test selecting its own scratch)
 * starts a fresh writer there, as the test runtime's writer does, instead of
 * appending to the first root for the rest of the process. A writer that failed
 * stays failed while its root stays selected.
 */
function admit(selected: string): Writer | undefined {
  if (active === undefined || active.root !== selected) {
    if (!path.isAbsolute(selected)) return undefined;
    active = {
      root: selected,
      instance: crypto.randomBytes(16).toString("hex"),
      ordinal: 0,
      sequence: 0,
      bytes: 0,
      published: false,
      failed: false,
    };
  }
  return active.failed ? undefined : active;
}

/** Opens a token under `writer` with its next writer-local invocation. */
function open(
  writer: Writer,
  fields: Omit<E2ETrace.Token, "invocation">,
): E2ETrace.Token {
  const token: E2ETrace.Token = {
    invocation: String(++writer.ordinal),
    ...fields,
  };
  writers.set(token, writer);
  return token;
}

/** Marks the writer of `token`, or else of `root`, as failed. */
function fail(token: E2ETrace.Token | undefined, root?: string): void {
  const writer =
    token !== undefined
      ? writers.get(token)
      : active?.root === root
        ? active
        : undefined;
  if (writer !== undefined) writer.failed = true;
}

function append(writer: Writer, value: Buffer): void {
  appendTraceRow(
    path.join(writer.root, `${process.pid}-${writer.instance}.jsonl`),
    !writer.published,
    (fd) => {
      let offset = 0;
      while (offset < value.length) {
        const written = fs.writeSync(fd, value, offset, value.length - offset);
        if (written <= 0) throw new Error("trace short write");
        offset += written;
        writer.bytes += written;
      }
    },
  );
  writer.published = true;
}

function event(
  token: E2ETrace.Token,
  kind: string,
  pid: number | null,
  data: Record<string, unknown>,
  upper?: string,
): void {
  const writer = writers.get(token);
  if (writer === undefined || writer.failed) return;
  const record = {
    schema: 1,
    event: kind,
    writerPid: process.pid,
    instance: writer.instance,
    sequence: ++writer.sequence,
    at: new Date().toISOString(),
    invocation: `${writer.instance}:${token.invocation}`,
    pid,
    argv: token.argv,
    cwd: token.cwd,
    startLowerBound: token.lower,
    startUpperBound: upper,
    data: { writerRuntime: process.version, ...data },
  };
  const encoded = Buffer.from(JSON.stringify(record) + "\n");
  if (writer.bytes + encoded.length > WRITER_LIMIT - FAILURE_RESERVE) {
    integrity(token, "writer-budget-exceeded");
    return;
  }
  try {
    append(writer, encoded);
  } catch {
    integrity(token, "sink-io-failed");
  }
}

function payload(
  token: E2ETrace.Token,
  label: string,
  value: string | Buffer | null | undefined,
) {
  const writer = writers.get(token);
  if (
    value === null ||
    value === undefined ||
    writer === undefined ||
    writer.failed
  )
    return null;
  if (typeof value === "string") {
    if (Buffer.byteLength(value) > PAYLOAD_LIMIT) {
      integrity(token, "payload-budget-exceeded");
      return null;
    }
    return { text: value, representation: "returned-string" };
  }
  const content = value;
  if (
    content.length > PAYLOAD_LIMIT ||
    writer.bytes + content.length > WRITER_LIMIT - FAILURE_RESERVE
  ) {
    integrity(token, "payload-budget-exceeded");
    return null;
  }
  const filename = `${process.pid}-${writer.instance}-${token.invocation}-${label}.bin`;
  try {
    fs.writeFileSync(path.join(writer.root, filename), content, {
      flag: "wx",
      mode: 0o600,
    });
    writer.bytes += content.length;
    return { path: filename, bytes: content.length };
  } catch {
    // Charge the whole attempted payload conservatively even if its partial
    // write length cannot be recovered, leaving room only for failure metadata.
    writer.bytes += content.length;
    integrity(token, "payload-io-failed");
    return null;
  }
}

function integrity(token: E2ETrace.Token, reason: string): void {
  const writer = writers.get(token);
  if (writer === undefined) return;
  writer.failed = true;
  try {
    const encoded = Buffer.from(
      "\n" +
        JSON.stringify({
          schema: 1,
          event: "integrity-failure",
          writerPid: process.pid,
          instance: writer.instance,
          sequence: ++writer.sequence,
          at: new Date().toISOString(),
          invocation: `${writer.instance}:${token.invocation}`,
          pid: null,
          argv: [],
          cwd: null,
          data: { outcome: reason, writerRuntime: process.version },
        }) +
        "\n",
    );
    if (writer.bytes + encoded.length <= WRITER_LIMIT) append(writer, encoded);
  } catch {
    /* Missing/invalid sink remains a measurement failure. */
  }
}
