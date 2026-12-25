/**
 * Look up the declarations holding a project input during one rescan, before
 * the new matches are committed. Unselected declarations keep their matches.
 *
 * @param previous The declaration IDs holding each key before this event.
 * @param changes The new key of every selected ID, or undefined on removal.
 * @returns A presence check for keys with no new match and the IDs for
 *   fingerprinting a matched directory.
 *
 * @evidence contracts/common.md#principled-implementation A selected declaration loses its prior match even when it no longer names an input.
 * @evidence contracts/common.md#clear-and-simple-design The two lookups share one batch of selected declarations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each lookup accounts for aliases by declaration ID.
 * @evidence contracts/common.md#meaningful-documentation The inputs and the precondition of the presence check describe the unpublished state.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies opaque identity keys.
 * @evidence contracts/performance.md#efficient-algorithms Distinct lookups visit only the prior holders of each key and at most one pass over the changes.
 * @evidence contracts/performance.md#reuse-equivalent-work The first directory builds a reverse index shared by all subsequent lookups. Removal checks need no index.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lookups live for one scan and retain no prior batches.
 */
export function projectInputMatchHolders(
  previous: ReadonlyMap<string, ReadonlySet<string>>,
  changes: ReadonlyMap<string, string | undefined>,
): {
  retained(key: string): boolean;
  of(key: string): string[];
} {
  let selected: Map<string, string[]> | undefined;
  return {
    retained(key) {
      for (const id of previous.get(key) ?? [])
        if (!changes.has(id)) return true;
      return false;
    },
    of(key) {
      if (selected === undefined) {
        selected = new Map();
        for (const [id, target] of changes) {
          if (target === undefined) continue;
          const group = selected.get(target);
          if (group === undefined) selected.set(target, [id]);
          else group.push(id);
        }
      }
      const result: string[] = [];
      for (const id of previous.get(key) ?? [])
        if (!changes.has(id)) result.push(id);
      for (const id of selected.get(key) ?? []) result.push(id);
      return result;
    },
  };
}
