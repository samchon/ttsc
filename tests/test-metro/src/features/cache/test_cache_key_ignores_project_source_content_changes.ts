import { assertCacheKeyIgnoresProjectSourceContentChanges } from "../../internal/metro-cache";

/**
 * Verifies editing a project source's content leaves the static cache key
 * stable.
 *
 * Metro's static transformer key now carries project-wide inputs only; the
 * edited module's own content key changes and dependent modules are invalidated
 * through per-result evidence validated by the cache-store wrapper
 * (samchon/ttsc#2138).
 *
 * 1. Create a plugin-less project, prepare the snapshot, compute the key.
 * 2. Edit one source file; compute the key in a fresh transformer module.
 * 3. Assert the static keys remain equal.
 *
 * @evidence contracts/testing.md#behavioral-verification Rewriting src/app.ts from `number = 1` to `1 | 2 = 2` between two getCacheKey calls, each in a freshly loaded transformer module with identical options and a fake upstream, leaves the two keys equal.
 * @evidence contracts/testing.md#independent-expectations The expectation is a literal equality for an authored content edit to a file inside the include root; it does not recompute the digest. Oracle limit: the assertion proves content leaves the static key, while result-evidence invalidation is owned by the cache-restart regression test.
 * @evidence contracts/testing.md#distinguishing-cases One positive case: a content-only edit of the single project source. The unchanged-project equality control is not in this body; it is owned by test_cache_key_is_stable_across_runs_for_an_unchanged_project.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls fingerprint.prepareSnapshot and the transformer module's getCacheKey (fake CommonJS upstream) in-process over a temp project from createBareProject; no native compiler, consumer install or Metro process is started.
 */
export const test_cache_key_ignores_project_source_content_changes =
  async () => {
    await assertCacheKeyIgnoresProjectSourceContentChanges();
  };
