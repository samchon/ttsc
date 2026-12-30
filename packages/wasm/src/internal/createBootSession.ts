import { BootTtscWorkerTerminationError } from "../BootTtscWorkerTerminationError";
import { createMemFS } from "../createMemFS";
import { createProcessShim } from "../createProcessShim";
import type { IBootResult } from "../structures/IBootResult";
import type { IBootTtscOptions } from "../structures/IBootTtscOptions";
import type { ITtscApi } from "../structures/ITtscApi";

/**
 * Browser-Worker runtime boundary consumed by {@link createBootSession}.
 *
 * Isolates global slot binding, script loading, fetch and streaming
 * instantiation behind one object so `bootTtsc` binds real Worker globals while
 * tests drive the exact same boot state machine with plain values instead of
 * mutating `globalThis` or `WebAssembly`.
 *
 * @evidence contracts/common.md#principled-implementation Each member mirrors one browser Worker primitive required by wasm_exec.js and host.Expose without adding policy of its own.
 * @evidence contracts/common.md#clear-and-simple-design One runtime record holds every external effect, keeping single-flight coordination and cancellation pure inside createBootSession.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production and tests execute the exact same boot session; no test-only flag or global monkey-patching is needed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the boundary and why the seam exists, following the documentation skill.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources IBootRuntime is an interface describing caller-owned Worker primitives and retains nothing itself.
 * @evidenceExclude contracts/performance.md#efficient-algorithms IBootRuntime declares host operations and chooses no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work IBootRuntime declares host operations and coordinates no shared computation.
 */
export interface IBootRuntime {
  /**
   * Global object hosting `fs`, `process`, `Go`, `[apiName]`, and readiness
   * callbacks.
   */
  readonly globals: Record<string, unknown>;

  /** Current page/Worker location href used to resolve relative URLs, if any. */
  readonly locationHref?: string;

  /**
   * Synchronously load `wasm_exec.js` into {@link globals}.
   *
   * @evidence contracts/common.md#principled-implementation Mirrors browser Worker `importScripts` so runtime loading stays explicit at the injected boundary.
   * @evidence contracts/common.md#clear-and-simple-design One synchronous script-load callback isolates `wasm_exec.js` installation from boot state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production calls native `importScripts`; tests supply a plain function without mutating globals.
   * @evidence contracts/common.md#meaningful-documentation Native prose states synchronous loading into `globals` under the documentation skill.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface method signature acquires and retains no runtime resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface method signature chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface method signature coordinates no shared computation.
   */
  importScripts(url: string): void;

  /**
   * Fetch the `.wasm` binary with cancellation support.
   *
   * @evidence contracts/common.md#principled-implementation Mirrors standard `fetch(url, init)` so `AbortSignal` cancellation propagates through the injected boundary.
   * @evidence contracts/common.md#clear-and-simple-design Keeps binary network transfer behind one typed method on `IBootRuntime`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production delegates to browser `fetch`; tests inject plain responses without global monkey-patching.
   * @evidence contracts/common.md#meaningful-documentation Native prose states fetch purpose and cancellation support under the documentation skill.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface method signature acquires and retains no runtime resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface method signature chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface method signature coordinates no shared computation.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;

  /**
   * Compile and instantiate the fetched `.wasm` binary.
   *
   * @evidence contracts/common.md#principled-implementation Mirrors `WebAssembly.instantiateStreaming` to stream compilation without buffering a duplicate binary.
   * @evidence contracts/common.md#clear-and-simple-design Isolates WebAssembly instantiation behind one method on `IBootRuntime`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production delegates to `WebAssembly.instantiateStreaming`; tests pass a plain double without mutating `WebAssembly`.
   * @evidence contracts/common.md#meaningful-documentation Native prose states streaming compilation and instantiation under the documentation skill.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface method signature acquires and retains no runtime resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface method signature chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface method signature coordinates no shared computation.
   */
  instantiateStreaming(
    response: Response | PromiseLike<Response>,
    importObject: WebAssembly.Imports,
  ): Promise<WebAssembly.WebAssemblyInstantiatedSource>;
}

/**
 * One boot attempt shared by every caller that names the same API and binary.
 * `controller` cancels the shared attempt, `host` is the filesystem its runtime
 * binds, and `wasmExecUrl` is the runtime script it loaded; a joining caller
 * must not name a different host or script.
 */
interface BootInFlight {
  controller: AbortController;
  promise: Promise<IBootResult>;
  host: IBootResult["host"];
  wasmExecUrl: string;
}

interface BootCancellationReason {
  kind: "abort";
  reason?: unknown;
}

/** Options of one attempt after URL and host defaults have been resolved. */
type IBootAttempt = Required<
  Pick<IBootTtscOptions, "host" | "wasmUrl" | "wasmExecUrl">
>;

/**
 * Minimal shape of the `Go` constructor that `wasm_exec.js` exports on
 * `globalThis`. Only the members we actually use are typed here.
 */
interface IGoInstance {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

/**
 * Create a self-contained WASM boot coordinator over one {@link IBootRuntime}.
 *
 * Each session owns its single-flight map, per-API serialization chain, and
 * terminal-failure table. Concurrent calls with the same `(apiName, wasmUrl)`
 * share one boot; distinct URLs sharing `apiName` serialize over the shared
 * readiness slot; pre-runtime failures clear their entries for retry; failures
 * after `go.run` terminally poison `apiName` for that runtime.
 *
 * @evidence contracts/common.md#principled-implementation Follows the Go wasm_exec.js and host.Expose readiness protocol over the injected runtime boundary with monotonic single-flight and terminal poisoning semantics.
 * @evidence contracts/common.md#clear-and-simple-design All session-scoped maps belong to the returned closure rather than module-level globals; bootTtscOnce owns one attempt's setup and cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Installs missing fs/process shims and removes only what the failing attempt installed; never hides a post-go.run failure behind an unsafe retry.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain session state ownership, single-flight joining, serialization and post-start poisoning.
 * @evidence contracts/performance.md#efficient-algorithms Resolves each URL once per call, uses constant-time Map lookup, streams compilation without a second binary buffer, and cancels via events rather than polling.
 * @evidence contracts/performance.md#reuse-equivalent-work Equivalent `(apiName, resolvedWasmUrl)` calls with matching host and wasmExecUrl share one fetch and instantiation; distinct URLs serialize without sharing results.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Settlement removes caller and internal abort listeners; failed pre-start entries are deleted; successful keys, chain heads and terminal failures live with the session until Worker disposal.
 */
export function createBootSession(
  runtime: IBootRuntime,
): (options: IBootTtscOptions) => Promise<IBootResult> {
  const bootsInFlight = new Map<string, BootInFlight>();
  const terminalBootFailuresByApiName = new Map<
    string,
    BootTtscWorkerTerminationError
  >();
  const bootChainByApiName = new Map<string, Promise<unknown>>();

  const throwIfBootWorkerTerminated = (apiName: string): void => {
    const failure = terminalBootFailuresByApiName.get(apiName);
    if (failure) throw failure;
  };

  const poisonBootWorker = (
    apiName: string,
    cause: unknown,
  ): BootTtscWorkerTerminationError => {
    const failure = new BootTtscWorkerTerminationError(apiName, cause);
    terminalBootFailuresByApiName.set(apiName, failure);
    return failure;
  };

  const bootTtscOnce = async (
    { host, wasmUrl, wasmExecUrl }: IBootAttempt,
    apiName: string,
    signal: AbortSignal,
  ): Promise<IBootResult> => {
    let phase = "preparing the wasm host";
    const cancellation = createBootCancellationPromise(
      signal,
      apiName,
      () => phase,
    );
    let readyCb: (() => void) | undefined;
    let failedCb: ((err: unknown) => void) | undefined;
    let runtimeStarted = false;

    const globalAny = runtime.globals;
    const installedFs = !globalAny.fs;
    const installedProcess = !globalAny.process;
    let processShim: unknown;
    if (installedFs) globalAny.fs = host.fs;
    if (installedProcess) {
      processShim = createProcessShim();
      globalAny.process = processShim;
    }

    const restoreGlobals = (): void => {
      if (installedFs && globalAny.fs === host.fs) delete globalAny.fs;
      if (installedProcess && globalAny.process === processShim)
        delete globalAny.process;
    };

    try {
      if (globalAny.fs !== host.fs) {
        throw new Error(
          "bootTtsc: globalThis.fs belongs to a different host; supply its original MemFS host or boot in a fresh Worker.",
        );
      }
      throwIfBootCanceled(signal, apiName, phase);
      phase = `loading ${wasmExecUrl}`;
      runtime.importScripts(wasmExecUrl);
      throwIfBootCanceled(signal, apiName, phase);

      const ready = new Promise<void>((resolve, reject) => {
        readyCb = () => {
          delete globalAny[apiName + "Failed"];
          resolve();
        };
        failedCb = (err: unknown) => {
          delete globalAny[apiName + "Ready"];
          reject(err instanceof Error ? err : new Error(String(err)));
        };
        globalAny[apiName + "Ready"] = readyCb;
        globalAny[apiName + "Failed"] = failedCb;
      });

      const goCtor = (globalAny as { Go?: new () => IGoInstance }).Go;
      if (typeof goCtor !== "function") {
        throw new Error(
          `bootTtsc: globalThis.Go was not installed by ${wasmExecUrl} — the file may not have loaded (CSP block, wrong content type, 404), or it is not the wasm_exec.js shipped with the Go toolchain.`,
        );
      }
      const go = new goCtor();

      phase = `fetching ${wasmUrl}`;
      const response = await raceBootCancellation(
        runtime.fetch(wasmUrl, { signal }),
        cancellation.promise,
        signal,
        apiName,
        () => phase,
      );
      if (!response.ok) {
        throw new Error(
          `bootTtsc: failed to fetch ${wasmUrl}: ${response.status}`,
        );
      }
      phase = `instantiating ${wasmUrl}`;
      const wasm = await raceBootCancellation(
        runtime.instantiateStreaming(response, go.importObject),
        cancellation.promise,
        signal,
        apiName,
        () => phase,
      );

      runtimeStarted = true;
      const runPromise = Promise.resolve(go.run(wasm.instance));
      const earlyExit = runPromise.then(
        () => {
          throw new Error(
            `bootTtsc: the ${apiName} wasm runtime exited before signaling readiness (the host may have panicked; check the wasm stderr).`,
          );
        },
        (err: unknown) => {
          throw new Error(
            `bootTtsc: the ${apiName} wasm runtime failed before signaling readiness: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        },
      );
      earlyExit.catch(() => {});

      phase = `waiting for ${apiName} readiness`;
      await raceBootCancellation(
        Promise.race([ready, earlyExit]),
        cancellation.promise,
        signal,
        apiName,
        () => phase,
      );

      const api = (globalAny as Record<string, ITtscApi | undefined>)[apiName];
      if (!api)
        throw new Error(
          `bootTtsc: ${apiName} global was not set — was the wasm built with host.Expose(${JSON.stringify(apiName)}, ...)?`,
        );
      return { api, host };
    } catch (err) {
      restoreGlobals();
      if (runtimeStarted) throw poisonBootWorker(apiName, err);
      throw err;
    } finally {
      cancellation.dispose();
      if (globalAny[apiName + "Ready"] === readyCb)
        delete globalAny[apiName + "Ready"];
      if (globalAny[apiName + "Failed"] === failedCb)
        delete globalAny[apiName + "Failed"];
    }
  };

  return (options: IBootTtscOptions): Promise<IBootResult> => {
    const apiName = options.apiName ?? "ttsc";
    const base = runtime.locationHref ?? "http://local/";
    let wasmUrl: string;
    let wasmExecUrl: string;
    try {
      wasmUrl = resolveWasmUrl(options.wasmUrl, base);
      wasmExecUrl =
        options.wasmExecUrl !== undefined
          ? resolveWasmUrl(options.wasmExecUrl, base)
          : new URL("wasm_exec.js", wasmUrl).href;
    } catch (error) {
      return Promise.reject(error);
    }
    const key = JSON.stringify([apiName, wasmUrl]);
    const terminalFailure = terminalBootFailuresByApiName.get(apiName);
    if (terminalFailure) return Promise.reject(terminalFailure);
    const inflight = bootsInFlight.get(key);
    if (inflight) {
      if (
        (options.host !== undefined && options.host !== inflight.host) ||
        wasmExecUrl !== inflight.wasmExecUrl
      ) {
        return Promise.reject(
          new Error(
            `bootTtsc: ${apiName} is already bound to a different host or wasm_exec.js URL; use the original boot options or replace the Worker.`,
          ),
        );
      }
      attachBootCancellation(inflight, options.signal);
      return inflight.promise;
    }
    const controller = new AbortController();
    const host = options.host ?? createMemFS();
    const attempt: IBootAttempt = { host, wasmUrl, wasmExecUrl };
    const prior = bootChainByApiName.get(apiName) ?? Promise.resolve();
    const queuedCancellation = createBootCancellationPromise(
      controller.signal,
      apiName,
      () => "waiting for an earlier boot",
    );
    const queued = prior
      .catch(() => {
        /* don't propagate a prior boot's rejection — let this one run */
      })
      .then(() => {
        throwIfBootWorkerTerminated(apiName);
        throwIfBootCanceled(
          controller.signal,
          apiName,
          "waiting for an earlier boot",
        );
        queuedCancellation.dispose();
        return bootTtscOnce(attempt, apiName, controller.signal);
      });
    let entry!: BootInFlight;
    const promise = Promise.race([queued, queuedCancellation.promise])
      .catch((err) => {
        if (bootsInFlight.get(key) === entry) bootsInFlight.delete(key);
        throw err;
      })
      .finally(queuedCancellation.dispose);
    entry = { controller, promise, host, wasmExecUrl };
    bootsInFlight.set(key, entry);
    attachBootCancellation(entry, options.signal);
    bootChainByApiName.set(
      apiName,
      queued.catch(() => {}),
    );
    return promise;
  };
}

function resolveWasmUrl(wasmUrl: string, base: string): string {
  try {
    return new URL(wasmUrl, base).href;
  } catch {
    return wasmUrl;
  }
}

interface BootCancellation {
  promise: Promise<never>;
  dispose: () => void;
}

function attachBootCancellation(
  entry: BootInFlight,
  callerSignal: AbortSignal | undefined,
): void {
  const abortFromCaller = (): void => {
    if (!entry.controller.signal.aborted)
      entry.controller.abort({
        kind: "abort",
        reason: callerSignal?.reason,
      } satisfies BootCancellationReason);
  };
  if (callerSignal?.aborted) abortFromCaller();
  else callerSignal?.addEventListener("abort", abortFromCaller, { once: true });

  const cleanup = (): void => {
    callerSignal?.removeEventListener("abort", abortFromCaller);
  };
  void entry.promise.then(cleanup, cleanup);
}

function createBootCancellationPromise(
  signal: AbortSignal,
  apiName: string,
  getPhase: () => string,
): BootCancellation {
  let rejectCancellation!: (error: Error) => void;
  const promise = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  void promise.catch(() => {});
  const onAbort = (): void => {
    rejectCancellation(bootCancellationError(signal, apiName, getPhase()));
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    promise,
    dispose: () => signal.removeEventListener("abort", onAbort),
  };
}

async function raceBootCancellation<T>(
  work: Promise<T>,
  cancellation: Promise<never>,
  signal: AbortSignal,
  apiName: string,
  getPhase: () => string,
): Promise<T> {
  try {
    return await Promise.race([work, cancellation]);
  } catch (error) {
    if (signal.aborted)
      throw bootCancellationError(signal, apiName, getPhase());
    throw error;
  }
}

function throwIfBootCanceled(
  signal: AbortSignal,
  apiName: string,
  phase: string,
): void {
  if (signal.aborted) throw bootCancellationError(signal, apiName, phase);
}

function bootCancellationError(
  signal: AbortSignal,
  apiName: string,
  phase: string,
): Error {
  const reason = signal.reason as BootCancellationReason | undefined;
  const error = new Error(`bootTtsc: aborted while ${phase} for ${apiName}.`);
  const cause = reason?.kind === "abort" ? reason.reason : signal.reason;
  if (cause !== undefined) (error as Error & { cause?: unknown }).cause = cause;
  return error;
}
