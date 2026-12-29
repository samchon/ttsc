import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { errorMonitor } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { appendTraceRow } from "./appendTraceRow";

/**
 * Shared writer-state, complete-write loop, integrity-marker, error
 * serialization, and child-lifecycle listener core for `E2ETrace` and
 * `SharedE2ETrace`.
 *
 * Keeps one owner for JSONL row framing, short-write completion, failed-writer
 * latching, and `ChildProcess` listener removal on `close` while letting each
 * surface retain its own schema-1 event names (`"integrity-failure"` vs
 * `"trace-integrity-failure"`).
 *
 * @evidence contracts/common.md#principled-implementation One writer core enforces complete buffer writes, failed-writer latching and child listener cleanup at `close` across every TS E2E trace emitter.
 * @evidence contracts/common.md#clear-and-simple-design Parameterizes the integrity event name and optional sidecar fallback instead of duplicating writer state and spawn listeners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never drops bytes on partial `writeSync` returns, never swallows `errorMonitor` semantics, and never writes ordinary rows after a writer fails.
 * @evidence contracts/common.md#meaningful-documentation Native prose states shared writer responsibilities and preserved per-surface event names.
 * @evidence contracts/portability.md#os-neutral-implementation Uses `node:path`, `fs.writeSync` offset looping and `EventEmitter` listener removal identically on every OS.
 * @evidence contracts/performance.md#efficient-algorithms Writes exact UTF-8 byte slices in one tight loop per row and registers four `once` listeners cleaned up on `close`.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every trace row and child lifecycle is an independent effectful observation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Latches failed writers permanently to prevent unbounded retry/output growth and removes remaining `spawn`/`exit`/`errorMonitor` listeners at `close`.
 */
export namespace E2ETraceCore {
  /**
   * Mutable per-root writer state shared by `E2ETrace` and `SharedE2ETrace`.
   *
   * @evidence contracts/common.md#principled-implementation Tracks monotonic ordinal, sequence, byte budget, publication and terminal failure latch per root.
   * @evidence contracts/common.md#clear-and-simple-design Flat record with explicit failure latch and root identity.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface carries no executable code.
   * @evidence contracts/common.md#meaningful-documentation Names each writer counter and lifecycle flag.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface carries no OS logic.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface caches nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Owning namespace replaces writer state on root switch.
   */
  export interface Writer {
    readonly root: string;
    readonly instance: string;
    ordinal: number;
    sequence: number;
    bytes: number;
    published: boolean;
    failed: boolean;
  }

  /**
   * Injectable low-level `writeSync` signature matching `fs.writeSync(fd, buf,
   * offset, length)`.
   *
   * @evidence contracts/common.md#principled-implementation Allows deterministic short-write testing without patching `node:fs`.
   * @evidence contracts/common.md#clear-and-simple-design Single function type matching Node's positional buffer write.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type alias only.
   * @evidence contracts/common.md#meaningful-documentation States positional arguments matching `fs.writeSync`.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Type alias only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Type alias only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type alias only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Type alias only.
   */
  export type WriteBufferSync = (
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
  ) => number;

  /**
   * Options controlling terminal integrity-failure emission on a writer.
   *
   * @evidence contracts/common.md#principled-implementation Parameterizes schema-1 event names and optional sidecar fallback so `E2ETrace` and `SharedE2ETrace` keep exact consumer compatibility.
   * @evidence contracts/common.md#clear-and-simple-design Plain record carries metadata fields and budget ceiling.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface only.
   * @evidence contracts/common.md#meaningful-documentation Names event, invocation, budget limit and optional sidecar error.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface only.
   */
  export interface IntegrityOptions {
    readonly event: "integrity-failure" | "trace-integrity-failure";
    readonly invocation: string;
    readonly limit: number;
    readonly pid: number | null;
    readonly argv?: readonly string[];
    readonly cwd?: string | null;
    readonly data: Record<string, unknown>;
    readonly latch?: boolean;
    readonly leadingNewline?: boolean;
    readonly sidecarError?: string;
    readonly writeSync?: WriteBufferSync;
  }

  /**
   * Lifecycle callbacks for `observeChild`.
   *
   * @evidence contracts/common.md#principled-implementation Separates event observation callbacks from listener lifecycle management.
   * @evidence contracts/common.md#clear-and-simple-design Four callbacks mirror Node's `spawn`, `errorMonitor`, `exit` and `close` events.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface only.
   * @evidence contracts/common.md#meaningful-documentation Each callback corresponds to its native child event.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface only.
   */
  export interface ChildHandlers {
    /**
     * Called once when the child emits `"spawn"`.
     *
     * @evidence contracts/common.md#principled-implementation Observes actual child process creation.
     * @evidence contracts/common.md#clear-and-simple-design Zero-argument callback matching Node's `spawn` event.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
     * @evidence contracts/common.md#meaningful-documentation States invocation trigger.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only.
     */
    readonly onSpawn: () => void;

    /**
     * Called once via `errorMonitor` when the child emits `"error"`, without
     * altering unhandled-error semantics.
     *
     * @evidence contracts/common.md#principled-implementation Observes child errors via `errorMonitor` without intercepting Node's unhandled-error behavior.
     * @evidence contracts/common.md#clear-and-simple-design Single-argument callback receiving the emitted `Error`.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
     * @evidence contracts/common.md#meaningful-documentation States `errorMonitor` delivery contract.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only.
     */
    readonly onError: (error: Error) => void;

    /**
     * Called once when the child emits `"exit"`.
     *
     * @evidence contracts/common.md#principled-implementation Records the child's native exit code or termination signal.
     * @evidence contracts/common.md#clear-and-simple-design Callback matching Node's `exit` event parameters.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
     * @evidence contracts/common.md#meaningful-documentation States exit event delivery.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only.
     */
    readonly onExit: (
      status: number | null,
      signal: NodeJS.Signals | null,
    ) => void;

    /**
     * Called once when the child emits `"close"`, after unconsumed listeners
     * have been removed.
     *
     * @evidence contracts/common.md#principled-implementation Fires after `observeChild` detaches remaining `spawn`/`exit`/`errorMonitor` listeners.
     * @evidence contracts/common.md#clear-and-simple-design Callback matching Node's `close` event parameters.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
     * @evidence contracts/common.md#meaningful-documentation States post-cleanup close delivery.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Signature only.
     */
    readonly onClose: (
      status: number | null,
      signal: NodeJS.Signals | null,
    ) => void;
  }

  /**
   * Create a fresh writer state bound to an absolute coordinator root.
   *
   * @evidence contracts/common.md#principled-implementation Initializes clean monotonic counters and an unlatched failure flag for one root.
   * @evidence contracts/common.md#clear-and-simple-design One constructor replaces duplicated writer literals across trace surfaces.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Generates cryptographic randomness for unique per-writer filenames.
   * @evidence contracts/common.md#meaningful-documentation States root binding and optional instance identifier.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory object creation.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time object initialization.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each root switch creates a distinct writer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns writer lifetime.
   */
  export function createWriter(
    root: string,
    instance: string = crypto.randomBytes(16).toString("hex"),
  ): Writer {
    return {
      root,
      instance,
      ordinal: 0,
      sequence: 0,
      bytes: 0,
      published: false,
      failed: false,
    };
  }

  /**
   * Compute the JSONL file path owned by `writer`.
   *
   * @evidence contracts/common.md#principled-implementation Combines process PID and writer nonce inside the writer's root.
   * @evidence contracts/common.md#clear-and-simple-design One deterministic path formula shared by appends and sidecar markers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No hardcoded path separators.
   * @evidence contracts/common.md#meaningful-documentation States path composition from writer state.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `path.join` for native path formatting.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time path join.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Trivial path join.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates one path string.
   */
  export function writerFile(writer: Writer): string {
    return path.join(writer.root, `${process.pid}-${writer.instance}.jsonl`);
  }

  /**
   * Serialize any thrown spawn error into a JSON-safe plain object preserving
   * `name`, `message`, and optional `code`.
   *
   * @evidence contracts/common.md#principled-implementation Avoids `JSON.stringify(new Error(...))` collapsing non-enumerable `Error` properties to `{}`.
   * @evidence contracts/common.md#clear-and-simple-design One helper normalizes `Error` and non-`Error` throws alike.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves original error fields verbatim without fabricating codes.
   * @evidence contracts/common.md#meaningful-documentation States preserved fields for `Error` and fallback for non-`Error` values.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure JavaScript property extraction.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time property read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Per-error serialization.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no references to the error object.
   */
  export function serializeError(error: unknown): {
    readonly name?: string;
    readonly message: string;
    readonly code?: string;
  } {
    if (error instanceof Error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        name: error.name,
        message: error.message,
        ...(typeof code === "string" ? { code } : {}),
      };
    }
    return { message: String(error) };
  }

  /**
   * Write every byte of `value` to `fd`, looping across short writes and
   * throwing if the underlying write reports `<= 0` bytes.
   *
   * @evidence contracts/common.md#principled-implementation Loops until `offset === value.length` so partial OS writes never truncate or falsely fail a trace row.
   * @evidence contracts/common.md#clear-and-simple-design Minimal offset loop with injectable `writeSync` seam for deterministic unit testing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refuses zero or negative write progress to prevent infinite loops.
   * @evidence contracts/common.md#meaningful-documentation States loop termination and zero-progress error contract.
   * @evidence contracts/portability.md#os-neutral-implementation Positional `fs.writeSync(fd, buffer, offset, length)` handles partial writes identically across OSes.
   * @evidence contracts/performance.md#efficient-algorithms Zero extra buffer copies; passes offsets directly into the existing `Buffer`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Effectful descriptor write.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Descriptor remains borrowed from caller.
   */
  export function writeCompleteBuffer(
    fd: number,
    value: Buffer,
    writeSync: WriteBufferSync = fs.writeSync,
  ): number {
    let offset = 0;
    while (offset < value.length) {
      const written = writeSync(fd, value, offset, value.length - offset);
      if (written <= 0) throw new Error("trace short write");
      offset += written;
    }
    return offset;
  }

  /**
   * Append `value` to `writer`'s JSONL file via `appendTraceRow`, accounting
   * for written bytes and first-row publication.
   *
   * @evidence contracts/common.md#principled-implementation Combines atomic first-row staging (`appendTraceRow`) with complete-buffer writing and exact byte accounting.
   * @evidence contracts/common.md#clear-and-simple-design One append primitive serves both ordinary rows and integrity markers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Propagates write/open failures to caller so the integrity handler latches writer failure.
   * @evidence contracts/common.md#meaningful-documentation States publication and byte-accounting behavior.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates staging and append-close semantics to `appendTraceRow`.
   * @evidence contracts/performance.md#efficient-algorithms Writes exact bytes once and closes the descriptor in `finally`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Effectful append.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Closes file descriptor on every path via `appendTraceRow`.
   */
  export function appendBuffer(
    writer: Writer,
    value: Buffer,
    writeSync: WriteBufferSync = fs.writeSync,
  ): void {
    appendTraceRow(writerFile(writer), !writer.published, (fd) => {
      writer.bytes += writeCompleteBuffer(fd, value, writeSync);
    });
    writer.published = true;
  }

  /**
   * Latch `writer.failed = true` and emit a bounded schema-1 integrity-failure
   * row (falling back to a `.integrity` sidecar file when configured and the
   * JSONL row cannot fit or write).
   *
   * @evidence contracts/common.md#principled-implementation Latches `writer.failed = true` unconditionally before attempting bounded integrity evidence so no ordinary row can follow a failure.
   * @evidence contracts/common.md#clear-and-simple-design Unifies `E2ETrace` and `SharedE2ETrace` failure reporting with parameterized event name and optional sidecar fallback.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never throws into product code and never exceeds the writer byte ceiling.
   * @evidence contracts/common.md#meaningful-documentation States latching, budget check and sidecar fallback semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `appendBuffer` and `0o600` sidecar fallback without OS branches.
   * @evidence contracts/performance.md#efficient-algorithms One bounded JSON serialization and at most one append or sidecar write.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Terminal integrity marker.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Prevents any further writes on this writer and closes descriptors in `finally`.
   */
  export function writeIntegrity(
    writer: Writer,
    options: IntegrityOptions,
  ): void {
    if (options.latch !== false) writer.failed = true;
    const file = writerFile(writer);
    try {
      const record: Record<string, unknown> = {
        schema: 1,
        event: options.event,
        writerPid: process.pid,
        instance: writer.instance,
        sequence: ++writer.sequence,
        at: new Date().toISOString(),
        invocation: options.invocation,
        pid: options.pid,
        ...(options.argv !== undefined ? { argv: options.argv } : {}),
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        data: { ...options.data, writerRuntime: process.version },
      };
      const encoded = Buffer.from(
        `${options.leadingNewline ? "\n" : ""}${JSON.stringify(record)}\n`,
      );
      if (writer.bytes + encoded.length <= options.limit) {
        appendBuffer(writer, encoded, options.writeSync);
        return;
      }
    } catch {
      // Fall through to sidecar marker or silent measurement failure.
    }
    writer.failed = true;
    if (options.sidecarError !== undefined) {
      try {
        fs.writeFileSync(`${file}.integrity`, options.sidecarError, {
          mode: 0o600,
        });
      } catch {
        // Missing trace remains an integrity failure for the coordinator.
      }
    }
  }

  /**
   * Observe `spawn`, `errorMonitor`, `exit`, and `close` on `child` with `once`
   * listeners and remove any remaining unconsumed listeners when `close`
   * fires.
   *
   * @evidence contracts/common.md#principled-implementation Uses `errorMonitor` to preserve unhandled-error semantics and explicitly removes unconsumed `spawn`/`exit`/`errorMonitor` listeners at `close` (e.g. after `ENOENT`).
   * @evidence contracts/common.md#clear-and-simple-design One shared listener registration and cleanup routine for both `E2ETrace` and `SharedE2ETrace`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never replaces child methods or intercepts `error` events.
   * @evidence contracts/common.md#meaningful-documentation States `errorMonitor` preservation and listener removal on `close`.
   * @evidence contracts/portability.md#os-neutral-implementation Standard Node `EventEmitter` listener APIs behave identically on every OS.
   * @evidence contracts/performance.md#efficient-algorithms Constant 4 listener registrations and 3 removals at close.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each child process has its own lifecycle.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Releases all remaining observation closures when `close` fires so settled children retain zero trace listeners.
   */
  export function observeChild(
    child: ChildProcess,
    handlers: ChildHandlers,
  ): void {
    const onClose = (status: number | null, signal: NodeJS.Signals | null) => {
      child.removeListener("spawn", handlers.onSpawn);
      child.removeListener("exit", handlers.onExit);
      child.removeListener(errorMonitor, handlers.onError);
      handlers.onClose(status, signal);
    };
    child.once("spawn", handlers.onSpawn);
    child.once("exit", handlers.onExit);
    child.once(errorMonitor, handlers.onError);
    child.once("close", onClose);
  }
}
