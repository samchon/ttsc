/**
 * The configs that an `extends` value names, in declaration order.
 *
 * A string names one and an array names each of its strings. Anything else
 * names none, and the compiler reports it.
 *
 * @param extended The `extends` value as the config declares it.
 * @evidence contracts/common.md#principled-implementation Declaration order is kept, because a later base wins over an earlier one.
 * @evidence contracts/common.md#clear-and-simple-design It reads the shape alone. Resolution and merge stay with the readers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No base is invented for a malformed value.
 * @evidence contracts/common.md#meaningful-documentation The prose states every shape and who reports an invalid one.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It reads no file and parses no path.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the array.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure reading of one value shares no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned array is the caller's.
 */
export function extendsSpecifiers(extended: unknown): string[] {
  return (Array.isArray(extended) ? extended : [extended]).filter(
    (entry): entry is string => typeof entry === "string",
  );
}
