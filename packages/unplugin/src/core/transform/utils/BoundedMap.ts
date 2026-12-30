/**
 * Shared least-recently-used retention helpers for process-wide memo maps.
 *
 * JavaScript `Map` preserves insertion order in constant time. Deleting and
 * re-inserting on hit or update moves active keys to the newest end while
 * evicting the oldest keys when a map exceeds its entry cap.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Map insertion order maintains exact recency across reads and writes,
 *   evicting oldest entries whenever size exceeds the caller's positive limit.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One small namespace owns bounded LRU updates so memo maps do not duplicate
 *   eviction loops or wrap native Map instances in another container type.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Uses standard Map iteration and deletion without patching Map prototypes
 *   or retaining hidden shadow tables.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose states insertion-order recency semantics and caller-owned cap
 *   responsibility; members document hit promotion and write eviction.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Operates only on in-memory JavaScript Map entries with no filesystem, path
 *   or process interaction.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Hit promotion performs one lookup, delete and insert. Bounded writes perform
 *   one delete and insert plus one deletion per excess entry above `limit`.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Manages retention order on caller-owned maps without deciding entry validity.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Holds no state of its own; evicts excess keys from the supplied map so its
 *   entry count never exceeds `limit` after `set`.
 */
export namespace BoundedMap {
  /**
   * Read `key` and promote it to most-recently-used when present.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Distinguishes an absent key from a stored undefined value via `has` before
   *   re-inserting at the newest map position.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One three-step Map operation updates recency in place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Does not mutate values or fabricate entries for missing keys.
   * @evidence contracts/common.md#meaningful-documentation
   *   States hit promotion semantics for caller-owned Maps.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   Pure in-memory Map access with no native boundary.
   * @evidence contracts/performance.md#efficient-algorithms
   *   Performs constant Map operations without scanning other entries.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Returns the existing entry without computing or validating cached data.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Retains no handles or extra storage beyond the caller's Map.
   */
  export function touch<K, V>(map: Map<K, V>, key: K): V | undefined {
    if (!map.has(key)) return undefined;
    const value = map.get(key) as V;
    map.delete(key);
    map.set(key, value);
    return value;
  }

  /**
   * Store `value` under `key` as most-recently-used and evict oldest entries
   * above `limit`.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Re-inserting `key` places it at the newest position before evicting from
   *   the map's front until `map.size <= limit`.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One bounded insertion loop enforces the cap directly on the caller's Map.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Enforces the exact supplied cap rather than periodically clearing the
   *   entire map.
   * @evidence contracts/common.md#meaningful-documentation
   *   States recency placement and oldest-first eviction semantics.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   Pure in-memory Map mutation with no native boundary.
   * @evidence contracts/performance.md#efficient-algorithms
   *   Amortized constant work per write; evicts only entries exceeding `limit`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Maintains caller-owned retention order without deciding cache validity.
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Strictly bounds the caller's Map to at most
   *   `limit > 0 ? Math.floor(limit) : 0` entries, clearing the map when the
   *   effective integer cap is zero (including `0`, negative numbers, fractions
   *   below `1`, and `NaN`).
   */
  export function set<K, V>(
    map: Map<K, V>,
    key: K,
    value: V,
    limit: number,
  ): void {
    const cap = limit > 0 ? Math.floor(limit) : 0;
    map.delete(key);
    if (cap === 0) {
      map.clear();
      return;
    }
    map.set(key, value);
    for (const oldest of map.keys()) {
      if (map.size <= cap) break;
      map.delete(oldest);
    }
  }

  /**
   * Insert `key` into `set` as most-recently-used and evict oldest entries
   * above `limit`.
   *
   * @evidence contracts/common.md#principled-implementation Re-inserts `key` at the newest Set position before evicting oldest entries so active entries survive within `limit`.
   * @evidence contracts/common.md#clear-and-simple-design Mirrors `BoundedMap.set` for Set-backed memos without duplicating eviction loops across callers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Enforces the exact supplied cap instead of periodically clearing the whole Set.
   * @evidence contracts/common.md#meaningful-documentation States recency placement and oldest-first eviction on caller-owned Sets.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory Set mutation with no native boundary.
   * @evidence contracts/performance.md#efficient-algorithms Amortized constant work per insertion; evicts only entries exceeding `limit`.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Manages retention order on caller-owned Sets without deciding cache validity.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Strictly bounds `set` to at most `limit > 0 ? Math.floor(limit) : 0` entries.
   */
  export function add<K>(set: Set<K>, key: K, limit: number): void {
    const cap = limit > 0 ? Math.floor(limit) : 0;
    set.delete(key);
    if (cap === 0) {
      set.clear();
      return;
    }
    set.add(key);
    for (const oldest of set) {
      if (set.size <= cap) break;
      set.delete(oldest);
    }
  }
}
