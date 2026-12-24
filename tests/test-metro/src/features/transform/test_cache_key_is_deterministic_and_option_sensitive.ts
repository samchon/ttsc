import { assertCacheKeyIsDeterministicAndOptionSensitive } from "../../internal/metro-transform";

/**
 * Verifies getCacheKey is deterministic and option-sensitive.
 *
 * Metro folds the transformer's cache key into its persistent transform cache.
 * The key must be stable for identical options (so cache hits work) yet change
 * when options change (so stale transforms are not served). A non-stable
 * stringify or a missing option input would break one side or the other.
 *
 * 1. Compute getCacheKey twice for one option set, for a different one, and for a
 *    worker that inherited compiler arguments.
 * 2. Assert each is a 64-char hex digest, equal across its two calls.
 * 3. Assert that the three keys differ.
 *
 * @evidence contracts/testing.md#behavioral-verification On one prepared project, getCacheKey returns the same 64-character string twice for { exclude: ["a"] }, for { exclude: ["b"] } and for an inherited TTSC_TSGO_ARGS, and the three strings differ.
 * @evidence contracts/testing.md#independent-expectations Equality for repeated identical inputs and inequality for a changed option follow from the cache-reuse contract; no digest is recomputed in the test.
 * @evidence contracts/testing.md#distinguishing-cases The exclude ["b"] call and the inherited argument are one-field mutations of the first. Every state repeats its key, so a withdrawn key, which differs from every other one, cannot stand for a changed input.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls prepareSnapshot and the key of six workers in-process, each with an environment of its own; no native compile, consumer install or Metro host.
 */
export const test_cache_key_is_deterministic_and_option_sensitive =
  async () => {
    await assertCacheKeyIsDeterministicAndOptionSensitive();
  };
