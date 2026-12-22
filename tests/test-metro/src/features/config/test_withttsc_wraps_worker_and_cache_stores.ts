import { assertWithTtscWrapsWorkerAndCacheStores } from "../../internal/metro-config";

/**
 * Verifies withTtsc wires the worker transformer wrapper and cache-store
 * wrapper and preserves explicit worker/store choices across repeated
 * wrapping.
 *
 * 1. Wrap a config with no worker path or cache stores.
 * 2. Wrap a config carrying an absolute custom worker path and explicit store.
 * 3. Wrap the returned config again and assert worker and store identity.
 * 4. Vary invocation permission and verify hits against compiler arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification withTtsc returns an absolute worker.js transformerPath with the default original worker path, retains a custom absolute worker path in the internal key, wraps explicit cache stores preserving names, and repeated wrapping preserves worker paths and wrapped store identity.
 * @evidence contracts/testing.md#independent-expectations Authored worker suffix, absolute custom file path, store name and object identities define every expected value.
 * @evidence contracts/testing.md#distinguishing-cases Separates a default worker that is absent, hoisted or beside Metro, a relative worker, a foreign worker.js with and without a manifest, a wrapped worker without its record, explicit stores and repeated wrapping with identical, changed or omitted permissions.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls withTtsc from packages/metro source in-process on temporary project roots with fake store objects, restoring TTSC_METRO_OPTIONS and session environment afterwards; no native compile or Metro host starts.
 */
export const test_withttsc_wraps_worker_and_cache_stores = async () => {
  await assertWithTtscWrapsWorkerAndCacheStores();
};
