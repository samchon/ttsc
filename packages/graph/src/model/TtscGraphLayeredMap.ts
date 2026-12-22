/**
 * An immutable map whose successor shares every entry it does not change.
 *
 * A resident generation has indexes over the whole project, and its successor
 * differs from it by one edit. Copying an index for each edit costs the project
 * (samchon/ttsc#2694), and changing it in place would change the older
 * generation, which a caller may still hold.
 *
 * So a map is a stack of layers, the newest last, each holding the entries one
 * or more edits changed. A layer is merged into the one below once it is half
 * as large, which keeps the stack logarithmic and every entry's share of the
 * merging too. A dropped map releases the layers no other map uses.
 *
 * @evidence contracts/common.md#principled-implementation A lookup takes the newest layer naming the key, and a layer never changes once a map holds it, so each map answers for its own generation.
 * @evidence contracts/common.md#clear-and-simple-design Lookup and succession are the two operations; how many layers there are is known to this class alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Older maps keep their answers by construction, not by an assumption that nobody holds them.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why neither a copy nor a change in place serves, and what bounds the stack.
 * @evidenceExclude contracts/performance.md#efficient-algorithms advance owns the merging and get the search.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work advance decides which layers a successor shares.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources advance bounds the layers; the declaration acquires nothing.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation holds maps in memory.
 */
export class TtscGraphLayeredMap<K, V extends {}> {
  /** Newest last. Above the first, an undefined value marks a deleted key. */
  private readonly layers: readonly ReadonlyMap<K, V | undefined>[];

  private constructor(layers: readonly ReadonlyMap<K, V | undefined>[]) {
    this.layers = layers;
  }

  /**
   * A map of these entries, which the caller must not change any more.
   *
   * @evidence contracts/common.md#principled-implementation The entries become the lowest layer as they are.
   * @evidence contracts/common.md#clear-and-simple-design One factory starts a stack; every other map comes from advance.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Ownership is stated instead of being hidden behind a copy.
   * @evidence contracts/common.md#meaningful-documentation The headline states the transfer of ownership.
   * @evidence contracts/performance.md#efficient-algorithms The entries are adopted without a pass over them.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The first map of a stack has no predecessor.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The map holds the entries its caller gave.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation holds a map in memory.
   */
  static of<K, V extends {}>(
    entries: ReadonlyMap<K, V>,
  ): TtscGraphLayeredMap<K, V> {
    return new TtscGraphLayeredMap<K, V>([entries]);
  }

  /**
   * The value of a key, or undefined when the map lacks it.
   *
   * @evidence contracts/common.md#principled-implementation The newest layer that names the key decides, a deletion included.
   * @evidence contracts/common.md#clear-and-simple-design One loop serves every lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A deleted key answers undefined instead of the older layer's value.
   * @evidence contracts/common.md#meaningful-documentation The headline states the answer for an absent key.
   * @evidence contracts/performance.md#efficient-algorithms A fresh map costs one lookup and an edited one at most a lookup for each of its logarithmically many layers.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A lookup borrows a stored value.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is allocated or retained.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation looks up a map in memory.
   */
  get(key: K): V | undefined {
    for (let index = this.layers.length - 1; index >= 0; index--) {
      const layer = this.layers[index]!;
      const value = layer.get(key);
      if (value !== undefined || layer.has(key)) return value;
    }
    return undefined;
  }

  /**
   * The successor with these entries, where undefined deletes a key.
   *
   * This map keeps its answers. The caller must not change changes any more.
   *
   * @evidence contracts/common.md#principled-implementation The changes become the newest layer. Merging it down keeps the newer entry of a key, and the lowest layer needs no mark for a deleted one.
   * @evidence contracts/common.md#clear-and-simple-design One rule decides about every merge: a layer stays while it is more than twice as large as the one above.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A merge writes a new layer, so no map that shares the merged ones changes.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what a deletion looks like and who owns the argument.
   * @evidence contracts/performance.md#efficient-algorithms An edit costs its own entries. A merge at least grows a layer by half, so an entry takes part in logarithmically many of them, and the project's entries only once the edits amount to half of them.
   * @evidence contracts/performance.md#reuse-equivalent-work Every layer above which nothing was merged is shared with this map.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Superseded entries stay at most until the layers above reach half of the one that holds them.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation merges maps in memory.
   */
  advance(
    changes: ReadonlyMap<K, V | undefined>,
  ): TtscGraphLayeredMap<K, V> {
    if (changes.size === 0) return this;
    const layers = [...this.layers];
    let top = changes;
    while (layers.length !== 0 && layers.at(-1)!.size <= 2 * top.size) {
      const merged = new Map(layers.pop()!);
      for (const [key, value] of top)
        if (value === undefined && layers.length === 0) merged.delete(key);
        else merged.set(key, value);
      top = merged;
    }
    layers.push(top);
    return new TtscGraphLayeredMap<K, V>(layers);
  }
}
