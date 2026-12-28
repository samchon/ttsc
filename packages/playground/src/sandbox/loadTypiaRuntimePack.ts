// Loads a CommonJS-style runtime pack for the playground's Execute sandbox.
//
// The pack JSON itself is built by the site (e.g. `pack-typia-runtime.cjs`
// in the ttsc website) and served at a site-chosen URL. It mirrors the
// layout the typia transform's emit references -- `typia/lib/internal/*`,
// `@typia/utils/lib/*`, etc. -- so a bundle's
// `require("typia/lib/internal/X")` resolves to the matching pack entry.
import { createPackLoader } from "../internal/createPackLoader";
import type { ILoadTypiaRuntimePackOptions } from "../structures/ILoadTypiaRuntimePackOptions";

const load = createPackLoader("loadTypiaRuntimePack");

/**
 * Fetches the prebuilt runtime pack once per URL and transport.
 *
 * Concurrent callers share one load. A caller abort cancels that shared
 * attempt; rejection removes it from the cache so the next call retries from
 * scratch. Successful packs remain cached. Nothing else ends the load: how long
 * a fetch takes belongs to the network, not to a number chosen here.
 *
 * @evidence contracts/common.md#principled-implementation The shared pack loader owns transport and cancellation, and this function returns source records for the resolver rather than evaluating packages.
 * @evidence contracts/common.md#clear-and-simple-design One call names the purpose; the resolver owns evaluation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The URL comes from the caller, and load failures remain failures; shared cancellation is an explicit public policy rather than a hidden timeout.
 * @evidence contracts/common.md#meaningful-documentation JSDoc separates the per-URL purpose from shared cancellation, eviction and network waiting; ILoadTypiaRuntimePackOptions documents the cancellation scope.
 */
export function loadTypiaRuntimePack(
  url: string,
  options: ILoadTypiaRuntimePackOptions = {},
): Promise<Record<string, string>> {
  return load(url, options);
}
