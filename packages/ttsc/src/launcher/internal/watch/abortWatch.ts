import { WatchSetupFailure } from "./WatchSetupFailure";

/**
 * Release a registration that failed to open and rethrow the opening error. A
 * failed release leaves both errors visible in order and preserves an opening
 * limit.
 *
 * @evidence contracts/common.md#principled-implementation Failure during setup still transfers cleanup to the opener.
 * @evidence contracts/common.md#clear-and-simple-design One release attempt precedes the rethrow.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A secondary failure cannot hide the first.
 * @evidence contracts/common.md#meaningful-documentation The summary states the order and the error contract.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The opener supplies the release operation.
 * @evidence contracts/performance.md#efficient-algorithms Calls the supplied release once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A failed registration has no reusable answer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the reported errors outlive the release attempt.
 */
export function abortWatch(error: unknown, release: () => void): never {
  try {
    release();
  } catch (failure) {
    throw new WatchSetupFailure(error, failure);
  }
  throw error;
}
