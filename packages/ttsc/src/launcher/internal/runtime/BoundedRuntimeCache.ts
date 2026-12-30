/**
 * Bounded FIFO `Map` and `Set` collections for per-process runtime hook caches
 * (`installRuntimeHooks`).
 *
 * Keeps zero imports so preload-safe modules can retain bounded metadata maps
 * without pulling compiler or filesystem dependencies onto the `ttsx` startup
 * path.
 *
 * @evidence contracts/common.md#principled-implementation Standard `Map` and `Set` subclasses enforce a positive entry limit directly on every insertion, including writes made by downstream helpers such as `resolveOwningProjectConfig`.
 * @evidence contracts/common.md#clear-and-simple-design Two minimal subclasses replace repeated ad-hoc eviction helpers and guarantee no caller can bypass the cap.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses standard ES6 `Map`/`Set` insertion-order iteration rather than patching native prototypes.
 * @evidence contracts/common.md#meaningful-documentation Native prose states FIFO eviction semantics and zero-import preload safety.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory ES6 collection subclasses with no OS or filesystem operations.
 * @evidence contracts/performance.md#efficient-algorithms O(1) amortized `set`/`add` and oldest-key eviction via insertion-ordered Map/Set iterators.
 * @evidence contracts/performance.md#reuse-equivalent-work Retains recent cache entries up to the configured cap while refreshing recency on key updates.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Hard-caps retained entries at `limit` so long-running `ttsx`/`ttsc/register` processes cannot grow hook metadata maps without bound.
 */
export namespace BoundedRuntimeCache {
  function assertPositiveLimit(limit: number): number {
    if (!Number.isSafeInteger(limit) || limit <= 0) {
      throw new RangeError(
        `BoundedRuntimeCache limit must be a positive safe integer, got ${limit}`,
      );
    }
    return limit;
  }

  /**
   * Insertion-ordered `Map` capped at `limit` entries with FIFO eviction on
   * overflow and recency refresh on key re-insertion.
   *
   * @evidence contracts/common.md#principled-implementation Evicts the oldest entry before exceeding `limit` and refreshes insertion order when updating an existing key.
   * @evidence contracts/common.md#clear-and-simple-design Drop-in `Map<K, V>` subclass transparent to helpers accepting `Map`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects non-positive limits upfront rather than silently storing zero or unbounded entries.
   * @evidence contracts/common.md#meaningful-documentation States capacity bound and update ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory Map subclass.
   * @evidence contracts/performance.md#efficient-algorithms O(1) `set` and eviction.
   * @evidence contracts/performance.md#reuse-equivalent-work Preserves hot keys up to `limit`.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Size never exceeds `limit`.
   */
  export class FifoMap<K, V> extends Map<K, V> {
    private readonly limit: number;

    public constructor(limit: number) {
      super();
      this.limit = assertPositiveLimit(limit);
    }

    /**
     * Insert or update `key`, refreshing recency and evicting the oldest entry
     * when at capacity.
     *
     * @evidence contracts/common.md#principled-implementation Deletes an existing key before re-inserting or evicts the oldest entry when `size >= limit`.
     * @evidence contracts/common.md#clear-and-simple-design Single override enforces the bound for every mutation path.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates storage to `Map.prototype.set`.
     * @evidence contracts/common.md#meaningful-documentation States recency refresh and eviction rule.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory operation.
     * @evidence contracts/performance.md#efficient-algorithms O(1) map operations.
     * @evidence contracts/performance.md#reuse-equivalent-work Keeps recently written keys resident.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Enforces `size <= limit`.
     */
    public override set(key: K, value: V): this {
      if (this.has(key)) this.delete(key);
      else if (this.size >= this.limit)
        this.delete(this.keys().next().value as K);
      return super.set(key, value);
    }
  }

  /**
   * Insertion-ordered `Set` capped at `limit` entries with FIFO eviction on
   * overflow.
   *
   * @evidence contracts/common.md#principled-implementation Ignores already-present values and evicts the oldest entry before exceeding `limit`.
   * @evidence contracts/common.md#clear-and-simple-design Drop-in `Set<T>` subclass enforcing bounded membership tracking.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects non-positive limits upfront and uses standard `Set` iteration order without prototype patching.
   * @evidence contracts/common.md#meaningful-documentation States capacity bound and duplicate handling.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory Set subclass.
   * @evidence contracts/performance.md#efficient-algorithms O(1) `add` and eviction.
   * @evidence contracts/performance.md#reuse-equivalent-work Preserves active values up to `limit`.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Size never exceeds `limit`.
   */
  export class FifoSet<T> extends Set<T> {
    private readonly limit: number;

    public constructor(limit: number) {
      super();
      this.limit = assertPositiveLimit(limit);
    }

    /**
     * Add `value` when absent, evicting the oldest entry if already at
     * capacity.
     *
     * @evidence contracts/common.md#principled-implementation Short-circuits on existing members and evicts the oldest value when `size >= limit`.
     * @evidence contracts/common.md#clear-and-simple-design Single override enforces the bound for every addition.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates storage to `Set.prototype.add`.
     * @evidence contracts/common.md#meaningful-documentation States duplicate and eviction semantics.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory operation.
     * @evidence contracts/performance.md#efficient-algorithms O(1) set operations.
     * @evidence contracts/performance.md#reuse-equivalent-work Keeps active members resident.
     * @evidence contracts/performance.md#bound-retention-and-release-resources Enforces `size <= limit`.
     */
    public override add(value: T): this {
      if (this.has(value)) return this;
      if (this.size >= this.limit) this.delete(this.values().next().value as T);
      return super.add(value);
    }
  }
}
