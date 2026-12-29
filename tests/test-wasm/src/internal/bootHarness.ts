// Node-side source-unit lifecycle harness for authored `createBootSession`.
//
// `bootTtsc` runs in a Web Worker and reaches for `importScripts`, `fetch`,
// `WebAssembly.instantiateStreaming`, and the `Go` constructor that
// `wasm_exec.js` installs. Rather than mutating `globalThis` or `WebAssembly`
// in tests, this harness constructs an isolated in-memory `IBootRuntime` and
// runs `createBootSession(runtime)` against it.
import type { IBootResult, IBootTtscOptions } from "@ttsc/wasm";

import {
  type IBootRuntime,
  createBootSession,
} from "../../../../packages/wasm/src/internal/createBootSession";

/** Controls handed to a fake `go.run` body so a case can steer readiness. */
export interface IFakeRuntime {
  /** The `apiName` this boot is waiting on. */
  readonly apiName: string;
  /** The exact `globals.fs` object visible to the runtime when it started. */
  readonly capturedFs: unknown;
  /** Bind `globals[apiName]` and fire the readiness resolver. */
  signalReady(api?: unknown): void;
  /** Fire the explicit `globals[apiName + "Failed"]` reject bridge. */
  signalFailed(error: unknown): void;
}

/** Behavior a case installs for one isolated boot runtime. */
export interface IBootStubOptions {
  /**
   * `Response.ok` status returned by successive `fetch` calls. A `< 400` status
   * is `ok`; `>= 400` drives the pre-`go.run` fetch-failure branch. Defaults to
   * a single `200`. The last entry repeats for any further calls.
   */
  fetchStatuses?: number[];
  /** Optional `locationHref` exposed by the fake Worker environment. */
  locationHref?: string;
  /**
   * Optional fetch implementation for stalled, rejected, and cancellation
   * cases. Receives the exact signal passed by `createBootSession`.
   */
  onFetch?: (
    url: string,
    signal: AbortSignal | undefined,
    call: number,
  ) => Promise<{ ok: boolean; status: number }>;
  /**
   * Optional streaming instantiation implementation for instantiation-failure
   * and cancellation cases.
   */
  onInstantiate?: () => Promise<WebAssembly.WebAssemblyInstantiatedSource>;
  /**
   * Fake `go.run` body, invoked once per attempt that completes instantiation.
   * Return the promise that represents the Go runtime's lifetime: a normal host
   * returns a never-settling promise after `signalReady`; an early exit returns
   * a settled promise without signaling.
   */
  onRun: (runtime: IFakeRuntime) => Promise<void>;
}

/** Mutable controls exposed to one isolated test scope without touching globals. */
export interface IBootHarness {
  /** Boot function bound to this harness's isolated runtime. */
  readonly boot: (options: IBootTtscOptions) => Promise<IBootResult>;
  /** Isolated global-object map representing the Worker's `globalThis`. */
  readonly globals: Record<string, unknown>;
  /**
   * Mutable runtime hooks so a test can simulate missing `Go` or custom
   * instantiation.
   */
  readonly runtime: {
    importScripts: (url: string) => void;
    instantiateStreaming: IBootRuntime["instantiateStreaming"];
  };
}

/** A default fake API object so `signalReady()` binds something inspectable. */
export const FAKE_API = Object.freeze({ version: () => ({ version: "test" }) });

/**
 * Create an isolated boot runtime and run `body` against it without mutating
 * any real Node global or `WebAssembly` property.
 */
export async function withBootStubs<T>(
  apiName: string,
  options: IBootStubOptions,
  body: (harness: IBootHarness) => Promise<T>,
): Promise<T> {
  const globals: Record<string, unknown> = {};
  let fetchCall = 0;
  const statuses = options.fetchStatuses ?? [200];

  const defaultImportScripts = (): void => {
    class FakeGo {
      public importObject: WebAssembly.Imports = {} as WebAssembly.Imports;
      public run(): Promise<void> {
        const runtime: IFakeRuntime = {
          apiName,
          capturedFs: globals.fs,
          signalReady(api: unknown = FAKE_API): void {
            globals[apiName] = api;
            const cb = globals[apiName + "Ready"];
            if (typeof cb === "function") (cb as () => void)();
          },
          signalFailed(error: unknown): void {
            const cb = globals[apiName + "Failed"];
            if (typeof cb === "function") (cb as (e: unknown) => void)(error);
          },
        };
        return options.onRun(runtime);
      }
    }
    globals.Go = FakeGo;
  };

  const defaultInstantiateStreaming: IBootRuntime["instantiateStreaming"] =
    options.onInstantiate ??
    (async () => ({
      instance: {} as WebAssembly.Instance,
      module: {} as WebAssembly.Module,
    }));

  const runtimeHooks = {
    importScripts: defaultImportScripts as (url: string) => void,
    instantiateStreaming: defaultInstantiateStreaming,
  };

  const boot = createBootSession({
    globals,
    locationHref: options.locationHref,
    importScripts: (url) => runtimeHooks.importScripts(url),
    fetch: (input, init) => {
      const call = fetchCall++;
      if (options.onFetch)
        return options.onFetch(
          String(input),
          init?.signal ?? undefined,
          call,
        ) as Promise<Response>;
      const status = statuses[Math.min(call, statuses.length - 1)]!;
      return Promise.resolve({ ok: status < 400, status } as Response);
    },
    instantiateStreaming: (response, importObject) =>
      runtimeHooks.instantiateStreaming(response, importObject),
  });

  return body({ boot, globals, runtime: runtimeHooks });
}
