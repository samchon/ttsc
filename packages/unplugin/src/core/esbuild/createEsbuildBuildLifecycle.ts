import type { TtscSharedBuildTransformCache } from "../transform/cache/TtscSharedBuildTransformCache";
import { beginTtscTransformBuild } from "../transform/cache/beginTtscTransformBuild";

/**
 * Own the started esbuild contexts sharing one transform cache.
 *
 * Every start opens a delivery pass, including repeated starts of one context.
 * Each started context holds the lease once, and only a started identity
 * releases it. The builds of a script follow each other, so the lease keeps the
 * generation for the next one after the last disposal (samchon/ttsc#2568).
 * Per-context watch bridges and sequence tokens remain independently owned by
 * each setup closure.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Weak owner identities hold the lease once per started context. An unknown
 *   disposal cannot release the hold of another context.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One weak set decides which starts and disposals reach the lease, which
 *   counts them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Uses the actual cache pass and lease without changing cache entries,
 *   substituting a compiler, or manufacturing notification authority.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose distinguishes repeated pass starts, counted cache ownership
 *   and independent per-context bridge ownership, following the documentation
 *   guidance.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Context identities and the borrowed cache are opaque; this operation
 *   chooses no native path, case policy or watch backend.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Weak-set membership avoids scanning contexts. Every start delegates a cache
 *   pass, and the lease owns the later reset.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Overlapping and consecutive contexts keep the same cache while each start
 *   still opens its own pass. Input validity remains the cache consumer's
 *   responsibility.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The controller borrows the cache and weakly retains context identities.
 *   The lease reclaims the cache after the last disposal; bridge close and
 *   cancellation of ongoing compilation belong to other owners.
 */
export function createEsbuildBuildLifecycle({
  cache,
  lease,
}: TtscSharedBuildTransformCache) {
  const owners = new WeakSet<object>();
  return {
    start(owner: object): void {
      if (!owners.has(owner)) {
        owners.add(owner);
        lease.acquire();
      }
      beginTtscTransformBuild(cache);
    },
    dispose(owner: object): void {
      if (owners.delete(owner)) lease.release();
    },
  };
}
