import type { locateUnresolvedImports } from "./locateUnresolvedImports";
import { runOnListingThread } from "./runOnListingThread";

/**
 * `locateUnresolvedImports` on a thread of its own, so a failed build's marker
 * and the watchers wait for nothing (#2231).
 *
 * @evidence contracts/common.md#principled-implementation The same question runs elsewhere, and its answer or its error returns once.
 * @evidence contracts/common.md#clear-and-simple-design The synchronous operation keeps the compiler invocation, and runOnListingThread owns the thread.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial or earlier answer replaces a failed one.
 * @evidence contracts/common.md#meaningful-documentation The summary states what no longer waits.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The thread's owner carries the request.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The function only names the operation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides when to ask again.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The thread's owner ends it with the answer.
 */
export function locateUnresolvedImportsInWorker(
  ...request: Parameters<typeof locateUnresolvedImports>
): Promise<ReturnType<typeof locateUnresolvedImports>> {
  return runOnListingThread("unresolved", ...request);
}
