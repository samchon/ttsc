/**
 * What Metro asks of one entry of its `cacheStores`.
 *
 * Metro calls `get` and `set` with a binary key and a JSON value. Its own file
 * store and HTTP store, and any store a project supplies, share this shape.
 *
 * @evidence contracts/common.md#principled-implementation The members are the calls Metro makes on a store; values stay unknown because any store or project can have written them.
 * @evidence contracts/common.md#clear-and-simple-design One structural type replaces a dependency on Metro's own classes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No member assumes a file store.
 * @evidence contracts/common.md#meaningful-documentation The comment names the callers and the stores that share the shape.
 * @evidence contracts/portability.md#os-neutral-implementation Keys are bytes, so no path or name rule applies.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type declares no computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type declares no work to reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type owns no state.
 */
export interface MetroCacheStore {
  /** Name Metro shows in its cache events. */
  name?: string;

  /**
   * The value under a key, or `null` or `undefined` when there is none.
   *
   * @evidence contracts/common.md#principled-implementation The answer is unknown because another version or project can have written it; both spellings of a miss are stated.
   * @evidence contracts/common.md#clear-and-simple-design One key gives one answer, now or later.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The type promises no shape of the stored value.
   * @evidence contracts/common.md#meaningful-documentation The summary states the answer and the miss.
   * @evidence contracts/portability.md#os-neutral-implementation The key is bytes, not a file name.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature performs no work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature performs no work to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The store owns what it keeps.
   */
  get: (key: Buffer) => unknown | Promise<unknown>;

  /**
   * Store a value under a key.
   *
   * @evidence contracts/common.md#principled-implementation The caller can wait for the write, because an entry must not precede its facts.
   * @evidence contracts/common.md#clear-and-simple-design One key and one value.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed write reaches the caller as an error or a rejection.
   * @evidence contracts/common.md#meaningful-documentation The summary states the operation.
   * @evidence contracts/portability.md#os-neutral-implementation The key is bytes, not a file name.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature performs no work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature performs no work to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The store owns what it keeps.
   */
  set: (key: Buffer, value: unknown) => void | Promise<void>;

  /**
   * Remove every value, where the store supports it.
   *
   * @evidence contracts/common.md#principled-implementation The member is optional, as Metro treats it.
   * @evidence contracts/common.md#clear-and-simple-design One operation without a selection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A store without the operation is not given a pretended one.
   * @evidence contracts/common.md#meaningful-documentation The summary states when the member is absent.
   * @evidence contracts/portability.md#os-neutral-implementation No path is named.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature performs no work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature performs no work to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The store owns what it releases.
   */
  clear?: () => void | Promise<void>;
}
