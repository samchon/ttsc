import type { listCompilerInputs } from "./listCompilerInputs";
import { runOnListingThread } from "./runOnListingThread";

/**
 * `listCompilerInputs` on a thread of its own (#2145).
 *
 * @evidence contracts/common.md#principled-implementation The same listing runs elsewhere, and its result or its error returns once.
 * @evidence contracts/common.md#clear-and-simple-design The synchronous listing keeps the only compiler invocation, and runOnListingThread owns the thread.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial or earlier membership replaces a failed listing.
 * @evidence contracts/common.md#meaningful-documentation The summary names the operation and where it runs.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The thread's owner carries the request.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The function only names the operation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier listing still stands.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The thread's owner ends it with the answer.
 */
export function listCompilerInputsInWorker(
  ...request: Parameters<typeof listCompilerInputs>
): Promise<ReturnType<typeof listCompilerInputs>> {
  return runOnListingThread("inputs", ...request);
}
