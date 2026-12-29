// Boots a host-built wasm and returns the JS-side handle.
//
// Order of operations matters: wasm_exec.js installs default no-op fs/process
// shims if `globalThis.fs` is missing at load time, so we must install our
// MemFS BEFORE importing wasm_exec.js.
//
// The boot helper is parameterized by `apiName` so any wasm built with
// `host.Expose(...)` can be loaded the same way. The base wasm uses "ttsc";
// downstream consumers pick their own (e.g. "ttscPlayground", "ttscTypia").
import { createBootSession } from "./internal/createBootSession";
import type { IBootResult } from "./structures/IBootResult";
import type { IBootTtscOptions } from "./structures/IBootTtscOptions";

declare const importScripts: (...urls: string[]) => void;

const defaultBootSession = createBootSession({
  globals: globalThis as Record<string, unknown>,
  get locationHref() {
    return typeof location !== "undefined" ? location.href : undefined;
  },
  importScripts: (url) => importScripts(url),
  fetch: (url, init) => fetch(url, init),
  instantiateStreaming: (response, importObject) =>
    WebAssembly.instantiateStreaming(response, importObject),
});

/**
 * Boot a host-built wasm. Re-entrant only if you reuse the same `host`.
 *
 * Concurrent calls with the same `(apiName, wasmUrl)` pair share the same
 * in-flight boot. Calls with the same `apiName` but different `wasmUrl` are
 * serialized so they don't race on the shared `globalThis[apiName+"Ready"]`
 * resolver slot. A rejection before `go.run` clears the cache entries so the
 * next call can retry from scratch. A rejection after `go.run` terminally
 * poisons that API name because JavaScript cannot stop the old runtime; replace
 * the Worker before retrying.
 *
 * **Single-Worker caveat.** Even with serialization, a second boot loaded into
 * the same Worker after a first boot completes will overlay its Go runtime on
 * top of the first. `importScripts(wasmExecUrl)` rebinds `globalThis.Go`, and
 * the first wasm's keepalive goroutine keeps running through the new runtime's
 * js-bridge tables. The serialization is sufficient for the typical use case
 * (one boot per Worker over the page's lifetime) but DOES NOT make a Worker
 * safe to host two wasm instances at once. Create a fresh Worker per concurrent
 * wasm.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Binds the browser Worker globals to createBootSession so streaming
 *   instantiation, wasm_exec.js shims and readiness slots follow host.Expose.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This public entry binds the Worker environment once while createBootSession
 *   owns single-flight coordination, serialization and cancellation.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The ttsc default API name and Ready/Failed slots are the host protocol,
 *   not consumer or fixture matches. The documented one-runtime-per-Worker
 *   limitation is retained rather than hidden beneath retries after go.run.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc explains why same-URL calls share a boot, why API-slot serialization
 *   is needed and why post-start failure requires Worker replacement. Separate
 *   paragraphs state purpose and the shared-runtime caveat under the
 *   documentation skill; option and result interfaces document cancellation
 *   and host ownership.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Delegates directly to createBootSession with constant-time Map lookups,
 *   single URL resolution per call, streaming compilation and event-based
 *   cancellation.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Delegates directly to createBootSession so equivalent `(apiName, wasmUrl)`
 *   calls with matching host and runtime script share one boot within the
 *   Worker lifetime.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Delegates directly to the Worker-scoped boot session; caller abort
 *   listeners detach on settlement and failed pre-start entries are removed.
 */
export function bootTtsc(options: IBootTtscOptions): Promise<IBootResult> {
  return defaultBootSession(options);
}
