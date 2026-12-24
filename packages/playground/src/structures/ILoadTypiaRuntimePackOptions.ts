import type { PlaygroundFetch } from "./IPlaygroundDependencyInstallOptions";

/**
 * Cancellation and transport of `loadTypiaRuntimePack`.
 *
 * @evidence contracts/common.md#principled-implementation Optional AbortSignal carries the caller's cancellation request without imposing a fabricated network deadline.
 * @evidence contracts/common.md#clear-and-simple-design Runtime URL is the loader's direct argument; this record contains cancellation and the transport.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Shared cancellation is an explicit supported behavior, not a hidden timeout; a caller passes its fetcher instead of replacing the global one.
 * @evidence contracts/common.md#meaningful-documentation The member comment states that cancellation ends the shared attempt, following native documentation and tag separation rules.
 */
export interface ILoadTypiaRuntimePackOptions {
  /** Cancel the shared in-flight load. */
  signal?: AbortSignal;

  /** Optional fetcher. Defaults to `globalThis.fetch`. */
  fetch?: PlaygroundFetch;
}
