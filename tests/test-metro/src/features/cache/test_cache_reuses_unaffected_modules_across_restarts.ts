import { assertMetroReusesUnaffectedModulesAcrossRestarts } from "../../internal/metro-evidence-cache";

/**
 * Verifies a Metro cache store reuses unaffected modules across starts while
 * invalidating modules whose recorded inputs changed.
 *
 * 1. Run a cold start through the production worker wrapper and wrapped cache
 *    store over an authored dependency graph.
 * 2. Restart unchanged and after the snapshot records an external input; require
 *    zero worker transforms.
 * 3. Edit unimported, shared-type, global, environment, node_modules, sibling,
 *    reachable-external and unreachable-external inputs; assert exact worker
 *    transform calls. Change a shared type between static-key computation and
 *    its transform, then restart unchanged and verify the reused output is the
 *    post-edit one.
 * 4. Add a root file and edit tsconfig; assert both move the static key and
 *    transform every module. Restore shared type and environment values and
 *    assert fresh dependent evidence validates again. Then declare one module
 *    volatile, and assert the next start transforms it alone.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production transformer.getCacheKey, worker.transform, wrapCacheStores, recordTransformEvidence and buildTransformEvidence through repeated Metro-shaped starts over real temporary files, counting every worker transform call for each edit.
 * @evidence contracts/testing.md#independent-expectations Exact expected transform counts derive from the authored module dependency map and literal source edits, not from implementation keys or evidence values; the key-to-transform race asserts the reused dependency text was authored after the edit.
 * @evidence contracts/testing.md#distinguishing-cases Covers unchanged hit, newly recorded external input, unimported edit, shared type edit, global declaration edit, node_modules and sibling type edits, environment change, reachable and unreachable external edits, key-to-transform change, root membership addition, config edit, A-B-A restorations and one volatile module among ordinary ones.
 * @evidence contracts/testing.md#execution-ownership One source unit runs in-process against private temporary project, sibling and worker-fixture roots, restores its environment variable and removes all roots in finally.
 */
export const test_cache_reuses_unaffected_modules_across_restarts =
  async () => {
    await assertMetroReusesUnaffectedModulesAcrossRestarts();
  };
