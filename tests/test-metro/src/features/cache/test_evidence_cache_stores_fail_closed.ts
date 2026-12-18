import { assertEvidenceCacheStoresFailClosed } from "../../internal/metro-evidence-store";

/**
 * Verifies wrapped Metro cache stores admit only current, well-formed
 * per-result evidence and never persist volatile results.
 *
 * 1. Store valid host and environment evidence and test hits, misses and A-B-A
 *    restoration, then candidate, graph and plugin-tree invalidation.
 * 2. Feed malformed, unsupported and volatile evidence through the raw and wrapped
 *    stores.
 * 3. Exercise array, factory, omitted-default, cleared and already-wrapped store
 *    shapes.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production wrapCacheStores and buildTransformEvidence over real temporary files, verifying hits, misses, restored hits, candidate/tree invalidation, skipped volatile writes, clearing and supported store shapes.
 * @evidence contracts/testing.md#independent-expectations Each expected hit or miss follows from literal authored file/environment changes and protocol shapes rather than recomputing keys or evidence values.
 * @evidence contracts/testing.md#distinguishing-cases Separates current evidence, changed and restored file/environment states, candidate appearance/removal, graph/plugin-tree edits, empty evidence, volatile results, multiple malformed protocol shapes, unsupported codecs and store configurations.
 * @evidence contracts/testing.md#execution-ownership One source unit owns its temporary root and in-memory stores in-process, restores its environment variable and removes the root in finally.
 */
export const test_evidence_cache_stores_fail_closed = async () => {
  await assertEvidenceCacheStoresFailClosed();
};
