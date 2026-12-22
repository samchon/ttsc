import type { InputObserverOperations } from "../observer/InputObserverOperations";

/**
 * The native operations a host watch bridge (`openHostWatchBridge`) uses,
 * replaceable for tests: those of its observer, and the timer that lands the
 * later moves of an unanswered signal.
 *
 * @evidence contracts/common.md#principled-implementation The bridge's one operation of its own, delayed work, joins the observer's native boundary.
 * @evidence contracts/common.md#clear-and-simple-design One table extends the observer's, so a session passes a single value.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A case injects its own schedule instead of replacing global timers.
 * @evidence contracts/common.md#meaningful-documentation The summary names the owner and what each part serves.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The added member carries no path, file identity or process value.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The table declares a capability; the bridge chooses when to use it.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The table declares a capability and computes nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The bridge owns and cancels every returned handle.
 */
export interface HostWatchBridgeOperations extends InputObserverOperations {
  /**
   * Run `callback` once after `delay` milliseconds unless it is canceled first.
   * The default is a Node timer that does not keep the process alive.
   *
   * @evidence contracts/common.md#principled-implementation A delay and a cancel handle are what the retry schedule needs of a timer.
   * @evidence contracts/common.md#clear-and-simple-design One call returns the handle that ends it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge never asks whether its timer is a scripted one.
   * @evidence contracts/common.md#meaningful-documentation The comment states the unit, the single run and the default.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The call carries no native value.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The signature declares no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signature declares no shared work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The bridge owns the returned handle.
   */
  later(callback: () => void, delay: number): { cancel(): void };
}
