import module from "node:module";
import {
  MessageChannel,
  type MessagePort,
  Worker,
  receiveMessageOnPort,
} from "node:worker_threads";

import { HeldTerminationSignals } from "../../../system/process/HeldTerminationSignals";
import { LexicalResolverThread } from "./LexicalResolverThread";

/**
 * Observe Node's package selection before it canonicalizes symlinks. The caller
 * retains the current thread's selection, including any local hooks. This
 * helper contributes a lexical witness from Node's standard resolver.
 *
 * @evidence contracts/common.md#principled-implementation A Worker uses native preserve-symlinks and delegates createRequire with the request's conditions. When the native hook is bypassed, only a matching worker startup configuration can supply a result.
 * @evidence contracts/common.md#clear-and-simple-design One lazy worker owns bounded synchronous queries and can serve both package manifests and direct config entries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only resolver conditions reach worker startup. Preloads, loaders, memory flags and NODE_OPTIONS are omitted, and failures supply no guessed path.
 * @evidence contracts/common.md#meaningful-documentation States the difference between the witness and the caller's resolver with local hooks.
 * @evidence contracts/portability.md#os-neutral-implementation Node worker and module APIs carry string paths. Windows does not need a witness for invalid POSIX names.
 * @evidence contracts/performance.md#efficient-algorithms The first POSIX package request starts one worker. Later queries use one bounded wait and one native resolution without relaunching the runtime or scanning directories in ttsc.
 * @evidence contracts/performance.md#reuse-equivalent-work One worker accepts different condition sets through native request hooks and starts with base unconditioned options so unconditioned calls share the same worker without relaunching.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One unreferenced worker is retained per caller isolate and each port is closed after its request. A failed transport is retired and does not retry on subsequent lookups.
 */
export function observeLexicalPackagePath(
  from: string,
  specifier: string,
  conditions?: readonly string[],
  transport: ObserveLexicalPackageTransport = DEFAULT_TRANSPORT,
): string | undefined {
  const slot = transport.state ?? sharedState;
  if (slot.unavailable) return undefined;
  const hostInput = {
    allowed: process.allowedNodeEnvironmentFlags,
    execArgv: process.execArgv,
    nodeOptions: process.env.NODE_OPTIONS,
  };
  const supportsRequestHooks = transport.supportsRequestHooks;
  const options = LexicalResolverThread.options(conditions, hostInput);
  const optionsKey = JSON.stringify(options);
  // When Node supports per-request registerHooks, start the reusable worker
  // with base (unconditioned) options so conditioned calls apply their
  // conditions via registerHooks and unconditioned calls match the worker's
  // own startup options without respawning or returning undefined.
  const startupOptions = supportsRequestHooks
    ? LexicalResolverThread.options(undefined, hostInput)
    : options;
  const startupKey = JSON.stringify(startupOptions);
  if (
    slot.worker !== undefined &&
    slot.worker.optionsKey !== optionsKey &&
    (!supportsRequestHooks || conditions === undefined)
  ) {
    replaceWorker(slot, slot.worker.instance);
  }
  let active: LexicalWorkerHandle;
  try {
    active =
      slot.worker?.instance ??
      acquireWorker(slot, transport, startupOptions, startupKey);
  } catch {
    slot.unavailable = true;
    return undefined;
  }
  const { port1, port2 } = new MessageChannel();
  const state = new Int32Array(new SharedArrayBuffer(4));
  try {
    active.postMessage({ from, specifier, conditions, state, reply: port2 }, [
      port2,
    ]);
    if (transport.wait(state, 0, 0, 5_000) === "timed-out") {
      retireWorker(slot, active);
      return undefined;
    }
    const result = receiveMessageOnPort(port1)?.message as
      | { selected?: string; conditionsApplied: boolean }
      | undefined;
    return result?.conditionsApplied === true ||
      slot.worker?.optionsKey === optionsKey
      ? result?.selected
      : undefined;
  } catch {
    retireWorker(slot, active);
    return undefined;
  } finally {
    port1.close();
    port2.close();
  }
}

/**
 * Injectable worker transport seam for `observeLexicalPackagePath`.
 *
 * @evidence contracts/common.md#principled-implementation Separates worker startup and synchronization wait from condition-key matching and retirement logic.
 * @evidence contracts/common.md#clear-and-simple-design Minimal handle interface allows deterministic unit tests without spawning real worker threads or waiting real time.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface carries no implementation.
 * @evidence contracts/common.md#meaningful-documentation Members describe startup, wait, hook support and optional isolated state.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface carries no platform work.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Interface runs no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface caches nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Callers own any supplied isolated state.
 */
export interface ObserveLexicalPackageTransport {
  readonly supportsRequestHooks: boolean;
  /**
   * Launch a lexical resolver worker handle with startup `options` and invoke
   * `onEnd` when the handle errors or exits.
   *
   * @evidence contracts/common.md#principled-implementation Encapsulates worker construction and terminal lifecycle notification behind one callback boundary.
   * @evidence contracts/common.md#clear-and-simple-design Separates worker creation from condition-key matching and port exchange.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only; concrete transports own implementation.
   * @evidence contracts/common.md#meaningful-documentation Describes startup options and exit callback contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only; default transport uses Node worker_threads.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Caller manages reuse of the returned handle.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller terminates and drops retired handles.
   */
  readonly start: (
    options: readonly string[],
    onEnd: () => void,
  ) => LexicalWorkerHandle;
  /**
   * Synchronously wait on `state[index]` until it differs from `value` or
   * `timeout` milliseconds elapse.
   *
   * @evidence contracts/common.md#principled-implementation Mirrors `Atomics.wait` return states so callers distinguish completion from timeout.
   * @evidence contracts/common.md#clear-and-simple-design Injectable wait boundary lets tests avoid real-time sleeps while production uses `HeldTerminationSignals.wait`.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Signature only.
   * @evidence contracts/common.md#meaningful-documentation States shared-memory wait semantics and timeout contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Signature only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Signature only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Synchronization is per-request.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  readonly wait: (
    state: Int32Array,
    index: number,
    value: number,
    timeout: number,
  ) => "ok" | "not-equal" | "timed-out";
  readonly state?: LexicalWorkerSlot;
}

interface LexicalWorkerHandle {
  postMessage(
    message: {
      from: string;
      specifier: string;
      conditions?: readonly string[];
      state: Int32Array;
      reply: MessagePort;
    },
    transferList: readonly MessagePort[],
  ): void;
  terminate(): Promise<number>;
}

interface LexicalWorkerSlot {
  worker?: { instance: LexicalWorkerHandle; optionsKey: string };
  unavailable: boolean;
}

const sharedState: LexicalWorkerSlot = { unavailable: false };

const DEFAULT_TRANSPORT: ObserveLexicalPackageTransport = {
  get supportsRequestHooks(): boolean {
    return typeof module.registerHooks === "function";
  },
  start(options, onEnd) {
    const created = new Worker(
      RESOLVE,
      LexicalResolverThread.workerOptions(options, process.env),
    );
    created.on("error", onEnd);
    created.once("exit", onEnd);
    created.unref();
    return created;
  },
  wait: HeldTerminationSignals.wait,
};

function replaceWorker(
  slot: LexicalWorkerSlot,
  active: LexicalWorkerHandle,
): void {
  if (slot.worker?.instance === active) slot.worker = undefined;
  void active.terminate().catch(() => undefined);
}

function retireWorker(
  slot: LexicalWorkerSlot,
  active: LexicalWorkerHandle,
): void {
  slot.unavailable = true;
  replaceWorker(slot, active);
}

/** Retain an idle worker without extending the owning process lifetime. */
function acquireWorker(
  slot: LexicalWorkerSlot,
  transport: ObserveLexicalPackageTransport,
  options: readonly string[],
  optionsKey: string,
): LexicalWorkerHandle {
  let created: LexicalWorkerHandle;
  const forget = () => {
    if (slot.worker?.instance === created) {
      slot.worker = undefined;
      slot.unavailable = true;
    }
  };
  created = transport.start(options, forget);
  slot.worker = { instance: created, optionsKey };
  return created;
}

const RESOLVE = `
const { createRequire, registerHooks } = require("node:module");
const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ from, specifier, conditions, state, reply }) => {
  let selected;
  let conditionsApplied = false;
  const observer = conditions !== undefined && typeof registerHooks === "function"
    ? registerHooks({ resolve(request, context, next) {
        if (request !== specifier) return next(request, context);
        conditionsApplied = true;
        return next(request, { ...context, conditions });
      } })
    : undefined;
  try {
    try { selected = createRequire(from).resolve(specifier); } catch {}
    reply.postMessage({ selected, conditionsApplied });
  }
  finally {
    observer?.deregister();
    reply.close();
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0);
  }
});
`;
