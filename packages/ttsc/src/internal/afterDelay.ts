/**
 * Call `end` once after a delay. The timer keeps no process alive.
 *
 * An owner that waits for time to pass takes this as its default and lets its
 * caller supply another one, so a test decides when the time is over.
 *
 * @param end What to do after the delay.
 * @param milliseconds At most 2^31 - 1, as every timer of Node.
 * @returns Cancels the call. It does nothing after the delay.
 * @evidence contracts/common.md#principled-implementation One timer of Node calls once, and clearing it is the only way the call does not come.
 * @evidence contracts/common.md#clear-and-simple-design Starting and canceling are one value, shared by every owner of a delay.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No owner reads the clock again to guess whether the time is over.
 * @evidence contracts/common.md#meaningful-documentation The prose states who supplies another one, the range and what cancels.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
 * @evidence contracts/performance.md#efficient-algorithms One timer and no polling.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every delay is its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The timer is released by its end or its canceling, and does not hold the process.
 */
export function afterDelay(end: () => void, milliseconds: number): () => void {
  const timer = setTimeout(end, milliseconds).unref();
  return () => clearTimeout(timer);
}
