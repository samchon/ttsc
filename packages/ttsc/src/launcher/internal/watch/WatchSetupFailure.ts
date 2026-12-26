import { isWatchLimit } from "./isWatchLimit";

/**
 * A watch failed to open and cleanup also failed (#3356).
 *
 * Only an opening limit stops the registration pass. Copy that code through
 * nested cleanups. Even if another watch closes, retrying now could hide a
 * failed release. Keep both errors in the order they occurred.
 *
 * @evidence contracts/common.md#principled-implementation Cleanup cannot change which resource prevented the opening. Each layer preserves the first limit and adds its release failure.
 * @evidence contracts/common.md#clear-and-simple-design One AggregateError subtype distinguishes failed cleanup from a refusal that can be retried.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The native code alone identifies exhaustion. No message or path decides it.
 * @evidence contracts/common.md#meaningful-documentation The summary explains ordering, code propagation and the retry boundary.
 * @evidence contracts/portability.md#os-neutral-implementation isWatchLimit owns the supported native codes.
 * @evidence contracts/performance.md#efficient-algorithms Reads one opening error and holds two references without walking nested errors.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each failed cleanup adds a distinct cause.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the two errors for the lifetime of this report.
 */
export class WatchSetupFailure extends AggregateError {
  /** The registration limit, absent for an ordinary refusal. */
  public readonly code?: string;

  /**
   * @param opening The first refusal, possibly with earlier cleanup errors.
   * @param cleanup The failure while releasing this layer's handles.
   */
  public constructor(opening: unknown, cleanup: unknown) {
    super(
      [opening, cleanup],
      opening instanceof Error ? opening.message : "ttsc: watch setup failed",
    );
    if (isWatchLimit(opening))
      this.code = (opening as NodeJS.ErrnoException).code!;
  }
}
