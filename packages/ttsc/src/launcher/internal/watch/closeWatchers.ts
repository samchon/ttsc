import type { DirectoryWatcher } from "./DirectoryWatcher";

/**
 * Attempt every subscription and remaining cleanup before reporting failures.
 * Preserve a single error unchanged and group multiple errors in call order.
 *
 * @evidence contracts/common.md#principled-implementation Failure to release one handle cannot prevent an independent close.
 * @evidence contracts/common.md#clear-and-simple-design Both watch owners use the same error collection and map retirement.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each close runs and the caller receives all failures.
 * @evidence contracts/common.md#meaningful-documentation The summary states the error and ordering guarantees.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Backend handles own native release.
 * @evidence contracts/performance.md#efficient-algorithms Visit each handle and cleanup once, storing only thrown errors.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shutdown computes no reusable result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each handle leaves its map before close can report an error, even when close throws.
 */
export function closeWatchers(
  groups: readonly Map<string, DirectoryWatcher>[],
  remaining: readonly (() => void)[] = [],
): void {
  const errors: unknown[] = [];
  for (const group of groups)
    for (const [key, watcher] of group) {
      group.delete(key);
      try {
        watcher.close();
      } catch (error) {
        errors.push(error);
      }
    }
  for (const finish of remaining)
    try {
      finish();
    } catch (error) {
      errors.push(error);
    }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, "ttsc: watch shutdown failed");
}
