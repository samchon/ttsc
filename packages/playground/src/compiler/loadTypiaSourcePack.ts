import { createPackLoader } from "../internal/createPackLoader";
import type { IInstallTypiaSourcePackOptions } from "../structures/IInstallTypiaSourcePackOptions";

const load = createPackLoader("loadTypiaSourcePack");

/**
 * Fetch the typia source pack JSON once per URL and transport identity.
 *
 * Concurrent callers share one load. A caller abort cancels that shared
 * attempt; rejection removes it from the cache so the next call retries from
 * scratch. Nothing else ends the load: how long a fetch takes belongs to the
 * network, not to a number chosen here.
 *
 * @evidence contracts/common.md#principled-implementation The shared pack loader owns transport and cancellation, and this function supplies source records to the mounting operation without coupling network loading to compiler execution.
 * @evidence contracts/common.md#clear-and-simple-design One call names the purpose; the options record already holds the URL, transport and signal.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The site supplies the URL and transport; no package name, test case or fixed deadline decides success, and a failure stays one.
 * @evidence contracts/common.md#meaningful-documentation JSDoc explains the once-per-URL purpose, shared cancellation, rejection eviction and why no timeout exists; IInstallTypiaSourcePackOptions documents the options.
 */
export function loadTypiaSourcePack(
  options: IInstallTypiaSourcePackOptions,
): Promise<Record<string, string>> {
  return load(options.url, options);
}
