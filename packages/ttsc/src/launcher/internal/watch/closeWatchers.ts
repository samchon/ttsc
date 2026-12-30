import { attemptEach } from "../../../system/process/attemptEach";
import type { DirectoryWatcher } from "./DirectoryWatcher";

/**
 * Close every watcher and run the remaining cleanup, and throw only then what
 * failed (`attemptEach`).
 *
 * @evidence contracts/common.md#principled-implementation Failure to release one handle cannot prevent an independent close.
 * @evidence contracts/common.md#clear-and-simple-design Both watch owners retire their maps here, and `attemptEach` collects the errors.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each close runs and the caller receives all failures.
 * @evidence contracts/common.md#meaningful-documentation The summary states the order and where the errors are described.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Backend handles own native release.
 * @evidence contracts/performance.md#efficient-algorithms Visit each handle and cleanup once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shutdown computes no reusable result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each handle leaves its map before close can report an error, even when close throws.
 */
export function closeWatchers(
  groups: readonly Map<string, DirectoryWatcher>[],
  remaining: readonly (() => void)[] = [],
): void {
  attemptEach(retirements(groups, remaining), (retire) => retire());
}

function* retirements(
  groups: readonly Map<string, DirectoryWatcher>[],
  remaining: readonly (() => void)[],
): Iterable<() => void> {
  for (const group of groups)
    for (const [key, watcher] of group)
      yield () => {
        group.delete(key);
        watcher.close();
      };
  yield* remaining;
}
