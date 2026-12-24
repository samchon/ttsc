import { assertCacheKeyForwardsAndFoldsUpstreamKey } from "../../internal/metro-transform";

/**
 * Verifies getCacheKey forwards Metro's args to, and folds in, the upstream
 * key.
 *
 * Metro calls getCacheKey with `{ projectRoot, enableBabelRCLookup }`. The
 * adapter must forward those to the upstream transformer's getCacheKey so a
 * `babel.config.js`/projectRoot change still busts the cache, and must still
 * produce a valid key when the upstream exposes no getCacheKey.
 *
 * 1. Compute getCacheKey for one prepared project with `enableBabelRCLookup` true
 *    and false against an upstream whose key echoes its arguments; assert that
 *    each repeats and that they differ.
 * 2. Compute both keys against an upstream that has no getCacheKey.
 * 3. Assert that they are one stable 64-character hex key.
 *
 * @evidence contracts/testing.md#behavioral-verification getCacheKey for one prepared project returns different repeatable keys for enableBabelRCLookup true versus false when the fake upstream's getCacheKey echoes its arguments, and returns one 64-character hex string across workers for both when the upstream exports no getCacheKey.
 * @evidence contracts/testing.md#independent-expectations The fake upstream key is a JSON echo of its first argument, so the authored true/false difference can only reach the result through forwarding; literal width and repeat equality establish the usable stable key required when an optional callback is absent.
 * @evidence contracts/testing.md#distinguishing-cases A forwarded-argument change moves the key of an upstream that hears it and not of one without getCacheKey. Repetition tells a moved key from a withdrawn one, and an absent optional callback from a failing callback.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls prepareSnapshot and getCacheKey from freshly loaded transformer modules in-process, with fake CommonJS upstreams written to a temp directory; no native compile, consumer install or Metro host.
 */
export const test_cache_key_forwards_and_folds_the_upstream_key = async () => {
  await assertCacheKeyForwardsAndFoldsUpstreamKey();
};
