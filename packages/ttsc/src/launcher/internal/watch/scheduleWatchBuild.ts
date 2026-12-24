/**
 * Groups edits for 60 ms from the first request, counting time spent waiting
 * for an active build and in the system before the request
 * (`watchChangeWaited`). Even an overdue batch yields to the event loop
 * (#2117). The event loop may deliver the callback later. Pass null after it
 * fires and cancel the pending timer on shutdown.
 *
 * @param pending The timer of the batch, or null when none waits.
 * @param start What starts the build.
 * @param elapsed Milliseconds the batch already waited, never negative.
 * @param delay The timer to start, `setTimeout` of Node by default.
 * @evidence contracts/common.md#principled-implementation The first request fixes the deadline. The caller supplies the milliseconds already waited. Later edits join the pending timer.
 * @evidence contracts/common.md#clear-and-simple-design The launcher owns the handle for cancellation and idle checks and supplies the same start callback throughout the session.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts All root and delegated requests use the same CLI interval.
 * @evidence contracts/common.md#meaningful-documentation The contract gives the interval, its origin, the scheduling limit and the caller's lifetime obligations.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Node timers require no filesystem, path or process operations.
 * @evidence contracts/performance.md#efficient-algorithms Each request checks one handle in constant time.
 * @evidence contracts/performance.md#reuse-equivalent-work The pending callback drains all changes accumulated before it starts.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One timer holds the callback until start or launcher shutdown.
 */
export function scheduleWatchBuild(
  pending: NodeJS.Timeout | null,
  start: () => void,
  elapsed = 0,
  delay: (
    start: () => void,
    milliseconds: number,
  ) => NodeJS.Timeout = setTimeout,
): NodeJS.Timeout {
  return pending ?? delay(start, Math.max(0, 60 - elapsed));
}
