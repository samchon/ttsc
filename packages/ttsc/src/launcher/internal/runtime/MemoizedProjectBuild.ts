/**
 * Per-process memoization of runtime project and root build outcomes, retaining
 * completed builds and admitted failures by key. A root that changes during
 * a failed build must remain eligible for a fresh attempt.
 *
 * A cached success can carry an optional validity predicate (for managed
 * runtime emit guards); when that predicate returns `false`, the key is built
 * again. A cached failure always rethrows the original error identity so
 * callers (such as `OwnedProjectSource.serve` catching `EmptyProjectEmitError`)
 * observe the exact classification on every subsequent lookup without repeating
 * compilation.
 *
 * @evidence contracts/common.md#principled-implementation Distinct success and failure records preserve exact returned values and thrown error identities, re-evaluating a cached success only when the caller's validity guard withdraws it.
 * @evidence contracts/common.md#clear-and-simple-design One small generic memoizer replaces paired success/failure Maps and repeated lookup/catch boilerplate across project selection, dependency builds and single-root builds.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only real producer outcomes are recorded; failures are never converted to null or empty builds and no global state is shared across instances.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains success revalidation, failure identity retention and single-build-per-process semantics.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory Map keyed by caller-supplied strings with no filesystem, path or process operation.
 * @evidence contracts/performance.md#efficient-algorithms A lookup or insertion uses a constant number of map operations plus the caller's optional validation, which may require native reads.
 * @evidence contracts/performance.md#reuse-equivalent-work Each key retains an admitted outcome for the memo lifetime. Caller predicates control success reuse and whether a failure may be stored.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains one outcome record per distinct key requested in this instance without an eviction cap, matching the process-lifetime build policy.
 */
export class MemoizedProjectBuild<T> {
  private readonly entries = new Map<
    string,
    { ok: true; value: T } | { ok: false; error: unknown }
  >();

  /**
   * Look up a previously recorded outcome for `key`. Rethrows a recorded
   * failure unchanged, returns `{ hit: true, value }` when a recorded success
   * still satisfies `isReusable`, or `{ hit: false }` on a miss or invalidated
   * success.
   *
   * @evidence contracts/common.md#principled-implementation Preserves exact recorded error identity and checks caller-supplied reusability before returning a cached success.
   * @evidence contracts/common.md#clear-and-simple-design One lookup handles hits, misses, revalidation and failure replay.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invalidated successes fall through as misses rather than returning stale outputs.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes hit, miss, invalidation and rethrown error.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure Map lookup with no native operation.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time Map lookup plus optional guard call.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses valid cached values and memoized errors directly.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Read-only inspection; acquires no resource.
   */
  public get(
    key: string,
    isReusable?: (value: T) => boolean,
  ): { hit: true; value: T } | { hit: false } {
    const entry = this.entries.get(key);
    if (entry === undefined) return { hit: false };
    if (!entry.ok) throw entry.error;
    if (isReusable === undefined || isReusable(entry.value)) {
      return { hit: true, value: entry.value };
    }
    return { hit: false };
  }

  /**
   * Record a completed build value for `key`.
   *
   * @evidence contracts/common.md#principled-implementation Stores the exact completed value under an explicit success discriminant.
   * @evidence contracts/common.md#clear-and-simple-design Single Map write.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Stores the caller's real value without cloning or fabrication.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the stored outcome.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure Map mutation.
   * @evidence contracts/performance.md#efficient-algorithms O(1) Map insertion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Recording establishes future lookup state; `get` and `run` perform reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Replaces any prior entry for `key` within this instance's Map.
   */
  public set(key: string, value: T): void {
    this.entries.set(key, { ok: true, value });
  }

  /**
   * Record a thrown build error for `key` while its inputs still hold. The
   * optional predicate must return false on an observation failure (#3497).
   *
   * @evidence contracts/common.md#principled-implementation Preserves the exact thrown value under an explicit failure discriminant.
   * @evidence contracts/common.md#clear-and-simple-design A supplied predicate decides whether this failure may enter the memo.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves arbitrary thrown values without coercing them to Error.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the stored failure.
   * @evidence contracts/portability.md#os-neutral-implementation The caller supplies any native revalidation. The memo treats its key as opaque.
   * @evidence contracts/performance.md#efficient-algorithms One optional check, which can read a single root, precedes at most one Map insertion.
   * @evidence contracts/performance.md#reuse-equivalent-work Only a failure admitted by the caller's input check can be replayed. The predicate itself is discarded.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Replaces any prior entry for `key` within this instance's Map.
   */
  public setError(
    key: string,
    error: unknown,
    isCurrent?: () => boolean,
  ): void {
    if (isCurrent?.() === false) return;
    this.entries.set(key, { ok: false, error });
  }

  /**
   * Return a valid memoized outcome for `key`, or execute `produce` once and
   * memoize either its return value or its thrown error.
   *
   * @evidence contracts/common.md#principled-implementation Replays cached successes and failures identically while invoking `produce` once on a miss or invalidated success.
   * @evidence contracts/common.md#clear-and-simple-design Combines `get`, `set` and `setError` in one call boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Original thrown errors are recorded and rethrown unchanged.
   * @evidence contracts/common.md#meaningful-documentation Native prose states single-execution memoization for both return and throw paths.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure Map operations and synchronous callback invocation.
   * @evidence contracts/performance.md#efficient-algorithms O(1) lookup plus at most one `produce` invocation per distinct key while valid.
   * @evidence contracts/performance.md#reuse-equivalent-work Avoids repeating `produce` across lookups sharing `key`.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Retains one outcome record per key in the instance Map.
   */
  public run(
    key: string,
    produce: () => T,
    isReusable?: (value: T) => boolean,
  ): T {
    const cached = this.get(key, isReusable);
    if (cached.hit) return cached.value;
    try {
      const value = produce();
      this.set(key, value);
      return value;
    } catch (error) {
      this.setError(key, error);
      throw error;
    }
  }
}
