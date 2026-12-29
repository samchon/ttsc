import {
  type ChildProcess,
  type SpawnOptions,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
  spawn as nativeSpawn,
  spawnSync as nativeSpawnSync,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { E2ETraceCore } from "./E2ETraceCore";
import { traceNativeIncarnation } from "./traceNativeIncarnation";

export { traceNativeIncarnation } from "./traceNativeIncarnation";

/**
 * Shared opt-in `TTSC_E2E_TRACE` writer and process-spawn observers for `ttsc`,
 * `@ttsc/unplugin`, `@ttsc/graph`, and `@ttsc/lint`.
 *
 * Each selected absolute root owns its own writer state (instance nonce,
 * monotonic sequence, ordinal, byte budget, and terminal failure latch) via
 * `E2ETraceCore`. Switching roots replaces the active writer cleanly instead of
 * silently writing into an earlier root. Unset tracing performs no filesystem
 * IO and allocates no writer.
 *
 * Writes open, append all bytes across short writes, and close in `finally`
 * with mode `0o600`. Missing, over-budget, or failed writes latch the writer
 * failed, record bounded integrity evidence (`"trace-integrity-failure"` or
 * `.integrity` sidecar), and never alter product results or contaminate product
 * streams.
 *
 * @evidence contracts/common.md#principled-implementation Per-root writer state correlates actual invocations and process lifecycle events in schema 1 via `E2ETraceCore` without altering return values, thrown errors, or normal emitter error semantics (`errorMonitor`).
 * @evidence contracts/common.md#clear-and-simple-design Delegates complete-buffer appends, terminal integrity failure latching, error serialization and `ChildProcess` listener cleanup to `E2ETraceCore` so `E2ETrace` and `SharedE2ETrace` share one core.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No global monkey-patching, no fabricated starts, no stale root singleton, and no writes after a latched writer failure; disabled mode delegates directly.
 * @evidence contracts/common.md#meaningful-documentation Prose states root switching, disabled zero-IO guarantee, complete short-write loops, byte limits and terminal integrity-failure reporting.
 * @evidence contracts/portability.md#os-neutral-implementation Native `path.isAbsolute`/`path.join` and append-close IO address coordinator-owned scratch roots on every OS; Linux proc incarnation sampling returns unavailable elsewhere.
 * @evidence contracts/performance.md#efficient-algorithms Disabled calls read one environment value. Enabled events serialize supplied fields once and write their UTF-8 bytes directly across short writes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Effectful process observations are never deduplicated across invocations.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains one active writer state per selected root (replaced on root change), latches failed writers permanently, closes every append descriptor in `finally`, removes unconsumed child listeners on `close`, and caps events at 64 MiB and writer output at 256 MiB by default.
 */
export namespace SharedE2ETrace {
  /**
   * Byte limits for one event and for one writer's cumulative output.
   *
   * @evidence contracts/common.md#principled-implementation Explicit per-event and per-writer byte ceilings enforce bounded trace emission.
   * @evidence contracts/common.md#clear-and-simple-design Two readonly numeric fields configure `SharedE2ETrace.open`.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface carries no executable code.
   * @evidence contracts/common.md#meaningful-documentation Fields name event and writer byte budgets.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface carries no OS logic.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface caches nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns limit objects.
   */
  export interface Limits {
    readonly event: number;
    readonly writer: number;
  }

  /**
   * One opened invocation correlation writing events under its root.
   *
   * @evidence contracts/common.md#principled-implementation Appends one schema-1 event correlated with the opened invocation ordinal.
   * @evidence contracts/common.md#clear-and-simple-design Single callback type hides writer state and serialization details from callers.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type alias carries no implementation.
   * @evidence contracts/common.md#meaningful-documentation Names event and optional fields parameters.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Type alias carries no OS logic.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Type alias runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type alias caches nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Callers drop the callback when the invocation ends.
   */
  export type RecordEvent = (
    event: string,
    fields?: Record<string, unknown>,
  ) => void;

  /**
   * Injectable spawn primitives and root selector for unit tests and hosts.
   *
   * @evidence contracts/common.md#principled-implementation Supplies spawn primitives, active root lookup, byte limits and optional incarnation sampler without patching globals.
   * @evidence contracts/common.md#clear-and-simple-design Plain record separates process primitives from trace correlation logic.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface carries no implementation.
   * @evidence contracts/common.md#meaningful-documentation Describes each injectable edge dependency.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface carries no OS logic.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface caches nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns edge references.
   */
  export interface SpawnEdge {
    readonly spawn: typeof nativeSpawn;
    readonly spawnSync: typeof nativeSpawnSync;
    /**
     * Read the active trace root directory for the current launch, or
     * `undefined` when tracing is disabled.
     *
     * @evidence contracts/common.md#principled-implementation Queried per spawn so root switches take effect immediately without stale singletons.
     * @evidence contracts/common.md#clear-and-simple-design Zero-argument getter decouples trace root selection from `process.env`.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
     * @evidence contracts/common.md#meaningful-documentation States return contract for disabled and enabled tracing.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work Must reflect current environment/root.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
     */
    readonly root: () => string | undefined;
    readonly limits?: Limits;
    readonly sampleIncarnation?: typeof traceNativeIncarnation;
  }

  /**
   * Open one invocation correlation under `root`, or return `undefined` when
   * tracing is disabled or `root` is not an absolute existing directory (when
   * `requireDirectory` is true).
   *
   * @evidence contracts/common.md#principled-implementation Switching `root` creates a fresh `E2ETraceCore.Writer` so events always land in the requested scratch directory, and a failed writer stays latched for its root.
   * @evidence contracts/common.md#clear-and-simple-design One writer-selection check produces a closure bound to its invocation ordinal, limits and `E2ETraceCore` append/integrity helpers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid or unwritable roots fail silently to `undefined` or a terminal integrity marker without affecting product execution; short writes loop to completion.
   * @evidence contracts/common.md#meaningful-documentation Parameters specify root, limits, directory validation and optional `writeSync` seam.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `path.isAbsolute`, `path.join` and `E2ETraceCore.appendBuffer` without platform branches.
   * @evidence contracts/performance.md#efficient-algorithms Disabled calls perform one truthiness check; enabled calls perform one complete append-close write per event until latched failed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation receives a distinct monotonic ordinal.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Active writer state is replaced when `root` changes; descriptors close in `finally`, byte budgets cap output, and failed writers emit zero further ordinary events.
   */
  export function open(
    root: string | undefined = process.env.TTSC_E2E_TRACE,
    options: {
      readonly limits?: Limits;
      readonly requireDirectory?: boolean;
      readonly writeSync?: E2ETraceCore.WriteBufferSync;
    } = {},
  ): RecordEvent | undefined {
    if (!root || !path.isAbsolute(root)) return undefined;
    if (options.requireDirectory === true) {
      try {
        if (!fs.statSync(root).isDirectory()) return undefined;
      } catch {
        return undefined;
      }
    }
    const limits = options.limits ?? DEFAULT_LIMITS;
    if (activeWriter === undefined || activeWriter.root !== root) {
      activeWriter = E2ETraceCore.createWriter(root, randomUUID());
    }
    const state = activeWriter;
    const invocation = `${state.instance}:${++state.ordinal}`;
    const record: RecordEvent = (event, fields = {}): void => {
      if (state.failed) return;
      let failure: string | undefined;
      let ioFailed = false;
      try {
        const extraData =
          fields.data !== null &&
          typeof fields.data === "object" &&
          !Array.isArray(fields.data)
            ? (fields.data as Record<string, unknown>)
            : {};
        const core = {
          schema: 1,
          event,
          writerPid: process.pid,
          instance: state.instance,
          sequence: ++state.sequence,
          at: new Date().toISOString(),
          invocation,
        };
        const body = Buffer.from(
          `${JSON.stringify({
            ...fields,
            ...core,
            data: { ...extraData, writerRuntime: process.version },
          })}\n`,
        );
        if (
          body.length > limits.event ||
          body.length > limits.writer - state.bytes
        ) {
          failure = "writer output budget exceeded";
        } else {
          try {
            E2ETraceCore.appendBuffer(state, body, options.writeSync);
          } catch (error) {
            ioFailed = true;
            throw error;
          }
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      if (failure !== undefined && event !== "trace-integrity-failure") {
        E2ETraceCore.writeIntegrity(state, {
          event: "trace-integrity-failure",
          invocation,
          latch: ioFailed,
          limit: limits.writer,
          pid: process.pid,
          data: {
            operation: "event-append",
            failedEvent: event,
            error: failure,
          },
          sidecarError: failure,
          writeSync: options.writeSync,
        });
      }
    };
    return record;
  }

  /**
   * Wrap `spawn` and `spawnSync` on `edge` so enabled tracing records attempt,
   * start (with Linux proc incarnation), error (`errorMonitor`), exit, close,
   * and synchronous results without altering return values or thrown errors.
   *
   * @evidence contracts/common.md#principled-implementation Uses `E2ETraceCore.observeChild` (`errorMonitor` + `close` listener cleanup) and `E2ETraceCore.serializeError` for synchronous throws while forwarding arguments and outcomes verbatim.
   * @evidence contracts/common.md#clear-and-simple-design One wrapper factory serves both production defaults and injected test edges.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Disabled tracing delegates straight to `edge.spawn` / `edge.spawnSync` with zero wrapper overhead.
   * @evidence contracts/common.md#meaningful-documentation Documents non-intrusive lifecycle observation and pass-through semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Preserves native command, argv, cwd and PID/status/signal values; incarnation sampling delegates to `traceNativeIncarnation`.
   * @evidence contracts/performance.md#efficient-algorithms Disabled calls perform one root check; enabled calls serialize fixed lifecycle metadata per spawn.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Process launches are effectful and never shared.
   * @evidence contracts/performance.md#bound-retention-and-release-resources `E2ETraceCore.observeChild` removes unconsumed `spawn`/`exit`/`errorMonitor` listeners at `close`; append descriptors close per event.
   */
  export function observeSpawns(
    edge: SpawnEdge = NATIVE_EDGE,
  ): Pick<SpawnEdge, "spawn" | "spawnSync"> {
    const sample = edge.sampleIncarnation ?? traceNativeIncarnation;
    const openOptions =
      edge.limits !== undefined ? { limits: edge.limits } : {};
    const spawn = ((...args: Parameters<typeof nativeSpawn>): ChildProcess => {
      const trace = open(edge.root(), openOptions);
      if (trace === undefined)
        return Reflect.apply(edge.spawn, undefined, args);
      const hasArgs = Array.isArray(args[1]);
      const argv = [
        args[0],
        ...(hasArgs ? (args[1] as readonly string[]) : []),
      ];
      const options = (hasArgs ? args[2] : args[1]) as SpawnOptions | undefined;
      const startLowerBound = new Date().toISOString();
      trace("process-attempt", {
        pid: null,
        argv,
        cwd: options?.cwd === undefined ? null : String(options.cwd),
        startLowerBound,
        data: {
          primitive: "spawn",
          cwdInherited: options?.cwd === undefined,
        },
      });
      let child: ChildProcess;
      try {
        child = Reflect.apply(edge.spawn, undefined, args);
      } catch (error) {
        trace("process-result", {
          pid: null,
          started: false,
          exitObserved: false,
          startLowerBound,
          startUpperBound: new Date().toISOString(),
          data: {
            outcome: "synchronous-spawn-error",
            error: E2ETraceCore.serializeError(error),
          },
        });
        throw error;
      }
      const startUpperBound = new Date().toISOString();
      let started = false;
      let exitObserved = false;
      E2ETraceCore.observeChild(child, {
        onSpawn: () => {
          started = true;
          trace("process-start", {
            pid: child.pid ?? null,
            started,
            startLowerBound,
            startUpperBound,
            data: { nativeIncarnation: sample(child.pid) },
          });
        },
        onError: (error) =>
          trace("process-error", {
            pid: child.pid ?? null,
            started,
            exitObserved,
            error: error.message,
            data: {
              error: error.message,
              code: (error as NodeJS.ErrnoException).code,
            },
          }),
        onExit: (status, signal) => {
          exitObserved = true;
          trace("process-exit", {
            pid: child.pid ?? null,
            started,
            exitObserved,
            status,
            signal,
          });
        },
        onClose: (status, signal) =>
          trace("process-close", {
            pid: child.pid ?? null,
            started,
            exitObserved,
            status,
            signal,
          }),
      });
      return child;
    }) as typeof nativeSpawn;

    const spawnSync = ((
      ...args: Parameters<typeof nativeSpawnSync>
    ): SpawnSyncReturns<string | Buffer> => {
      const trace = open(edge.root(), openOptions);
      if (trace === undefined)
        return Reflect.apply(edge.spawnSync, undefined, args);
      const hasArgs = Array.isArray(args[1]);
      const argv = [
        args[0],
        ...(hasArgs ? (args[1] as readonly string[]) : []),
      ];
      const options = (hasArgs ? args[2] : args[1]) as
        | SpawnSyncOptions
        | undefined;
      const startLowerBound = new Date().toISOString();
      trace("process-attempt", {
        pid: null,
        argv,
        cwd: options?.cwd === undefined ? null : String(options.cwd),
        startLowerBound,
        data: {
          primitive: "spawnSync",
          cwdInherited: options?.cwd === undefined,
        },
      });
      let result: SpawnSyncReturns<string | Buffer>;
      try {
        result = Reflect.apply(edge.spawnSync, undefined, args);
      } catch (error) {
        trace("process-result", {
          pid: null,
          started: false,
          exitObserved: false,
          startLowerBound,
          startUpperBound: new Date().toISOString(),
          data: {
            outcome: "synchronous-spawn-error",
            error: E2ETraceCore.serializeError(error),
          },
        });
        throw error;
      }
      trace("process-result", {
        pid: result.pid || null,
        started: result.pid > 0,
        exitObserved: result.status !== null || result.signal !== null,
        status: result.status,
        signal: result.signal,
        error: result.error?.message,
        startLowerBound,
        startUpperBound: new Date().toISOString(),
      });
      return result;
    }) as typeof nativeSpawnSync;

    return { spawn, spawnSync };
  }
}

const DEFAULT_LIMITS: SharedE2ETrace.Limits = {
  event: 64 * 1024 * 1024,
  writer: 256 * 1024 * 1024,
};

const NATIVE_EDGE: SharedE2ETrace.SpawnEdge = {
  spawn: nativeSpawn,
  spawnSync: nativeSpawnSync,
  root: () => process.env.TTSC_E2E_TRACE,
};

let activeWriter: E2ETraceCore.Writer | undefined;
