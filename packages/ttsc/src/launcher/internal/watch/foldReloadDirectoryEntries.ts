/**
 * Prepare the names that count in a reload directory for
 * {@link reloadDirectoryEntryCounts}: lower case, so every spelling a
 * case-insensitive filesystem accepts is found. On a case-sensitive one this
 * admits an entry too many, which its digest then settles, and never misses
 * one.
 *
 * @evidence contracts/common.md#principled-implementation Folding only widens what an event may concern; the directory's digest reads the exact names.
 * @evidence contracts/common.md#clear-and-simple-design One conversion, kept apart from the question it prepares.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory without names stays whole.
 * @evidence contracts/common.md#meaningful-documentation The prose states the direction of the imprecision and what settles it.
 * @evidence contracts/portability.md#os-neutral-implementation No filesystem's case rule is assumed.
 * @evidence contracts/performance.md#efficient-algorithms Linear in the names.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure conversion; its caller keeps the result.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned set belongs to the caller.
 */
export function foldReloadDirectoryEntries(
  names: Iterable<string> | undefined,
): ReadonlySet<string> | undefined {
  return names === undefined
    ? undefined
    : new Set([...names].map((name) => name.toLowerCase()));
}
