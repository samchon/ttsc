/**
 * Keep the 64 most recently used observations of one kind in this process.
 *
 * A long-lived host sees temporary SDKs, launchers and settings directories
 * (samchon/ttsc#3091). Independent limits keep hint churn from displacing
 * compiler or SDK digests. A miss asks the owner for a fresh observation or its
 * persistent record. Only the owner can decide whether an entry holds.
 *
 * @evidence contracts/common.md#principled-implementation A finite working set preserves recent observations while releasing inactive tool paths.
 * @evidence contracts/common.md#clear-and-simple-design A private insertion-ordered map shares the same promotion and eviction rules across tool observations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every key follows the same retention policy. Eviction never manufactures a tool answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states the limit and the owner's validation responsibility.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are opaque strings supplied by each native reader.
 * @evidence contracts/performance.md#efficient-algorithms A hit moves one entry to the end. An insertion evicts at most the oldest entry.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller validates every cached observation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each instance owns at most 64 entries after a write. Key and value sizes depend on the reader.
 */
export function createGoToolMemo<T>(): {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
} {
  const entries = new Map<string, T>();
  let newest: string | undefined;
  const set = (key: string, value: T): void => {
    if (key !== newest) entries.delete(key);
    entries.set(key, value);
    newest = key;
    if (entries.size > 64) entries.delete(entries.keys().next().value!);
  };
  return {
    get(key) {
      const value = entries.get(key);
      if (key !== newest && value !== undefined) set(key, value);
      return value;
    },
    set,
  };
}
