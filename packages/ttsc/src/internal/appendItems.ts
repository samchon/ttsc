/**
 * Append a collection in iteration order, preserving duplicates and the
 * target's existing prefix.
 *
 * @param target The array being built.
 * @param items The original items to append.
 *
 * @evidence contracts/common.md#principled-implementation Iteration order determines the appended sequence.
 * @evidence contracts/common.md#clear-and-simple-design The same operation accepts arrays and sets.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No item is filtered or truncated.
 * @evidence contracts/common.md#meaningful-documentation The description specifies ordering and mutation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This operation uses only JavaScript collections.
 * @evidence contracts/performance.md#efficient-algorithms One pass appends the supplied collection.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller keeps the output and its existing prefix.
 * @evidence contracts/performance.md#bound-retention-and-release-resources No inputs are retained outside the destination.
 */
export function appendItems<T>(
  target: T[],
  items: readonly T[] | ReadonlySet<T>,
): void {
  // A live array iterator would keep visiting its own additions.
  const source = items === target ? target.slice() : items;
  for (const item of source) target.push(item);
}
