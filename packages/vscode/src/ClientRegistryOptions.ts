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
  /** A server could not start. A start that was stopped is not a failure. */
  onStartFailure: (root: string, error: unknown) => void;

  /** A server did not stop in order. */
  onStopFailure: (root: string, error: unknown) => void;

  /** A queued task threw. Later tasks still run. */
  onTaskFailure: (error: unknown) => void;

  /**
   * Milliseconds to wait for a starting server to end. The language-client
   * library ends its process after two seconds.
   */
  stopTimeout: number;
};
