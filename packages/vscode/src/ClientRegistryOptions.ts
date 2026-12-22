/**
 * Reports and limits of a client registry.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Start, stop and planning failures have separate reports, because only a
 *   failed start leaves a project without its server.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Callbacks keep message wording and output channels outside the registry.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Every failure reaches a callback; none is dropped inside the registry.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Member comments state when each report happens and what the limit bounds.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   ClientRegistryOptions only describes values and opens no file or process.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   ClientRegistryOptions is a type definition with no computation to cost.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   ClientRegistryOptions is a type definition and coordinates no work across
 *   requests.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   ClientRegistryOptions is a type definition and owns no state or task.
 */
export type ClientRegistryOptions = {
  /**
   * A server could not start. A start that was stopped is not a failure.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The root travels with the error, because several projects start at once.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   The registry reports the event and leaves its wording to the caller.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   A failed start is reported instead of ending as a silent missing server.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment separates a failure from a start that was stopped on purpose.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   onStartFailure is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   onStartFailure is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   onStartFailure is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   onStartFailure is a function type and holds no state, handle or task.
   */
  onStartFailure: (root: string, error: unknown) => void;

  /**
   * A server did not stop in order.
   *
   * @evidence contracts/common.md#principled-implementation
   *   A failed stop is reported and not thrown, so other servers still stop.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   It has the shape of onStartFailure, with the root before the error.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The error reaches the caller instead of being swallowed during cleanup.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment states the event that causes the report.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   onStopFailure is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   onStopFailure is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   onStopFailure is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   onStopFailure is a function type and holds no state, handle or task.
   */
  onStopFailure: (root: string, error: unknown) => void;

  /**
   * A queued task threw. Later tasks still run.
   *
   * @evidence contracts/common.md#principled-implementation
   *   A task belongs to no single root, so only its error is reported.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   One callback covers every queued task whatever it planned.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The queue continues after the error but does not hide it.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment states that later tasks still run.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   onTaskFailure is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   onTaskFailure is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   onTaskFailure is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   onTaskFailure is a function type and holds no state, handle or task.
   */
  onTaskFailure: (error: unknown) => void;

  /** Clients that may stay open although no document needs them. */
  idleLimit: number;

  /** Milliseconds until a client that no document needs is stopped. */
  idleTimeout: number;

  /**
   * Run a task after some milliseconds, and return how to cancel it.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The caller supplies the clock, so a test decides when time passes.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   One function covers start and cancellation without a timer handle.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The clock is a parameter, so no global timer is replaced.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment states the unit and the meaning of the returned function.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   schedule is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   schedule is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   schedule is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   schedule is a function type; the registry cancels what it scheduled.
   */
  schedule: (task: () => void, delay: number) => () => void;

  /**
   * Milliseconds to wait for a starting server to end. The language-client
   * library ends its process after two seconds.
   */
  stopTimeout: number;
};
