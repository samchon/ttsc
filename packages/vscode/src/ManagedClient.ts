/**
 * What the client registry needs from one language client.
 *
 * The registry owns the order of starts and stops; the implementation owns the
 * transport and the editor messages. This boundary keeps the registry free of
 * the editor API.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The members separate a start in progress from a finished one, because the
 *   language-client library refuses to stop a client that is still starting.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Four members cover the lifetime. Requests and document routing stay with
 *   the concrete client.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The members describe public client operations and expose no library state.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Each member states when it settles or what it ends.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   ManagedClient only describes operations and opens no file or process.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   ManagedClient is a type definition with no computation to cost.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   ManagedClient is a type definition and coordinates no work across requests.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   ManagedClient is a type definition and owns no state, handle or task.
 */
export type ManagedClient = {
  /**
   * Start the server. Settles once it is ready or cannot become ready.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The promise follows the real start, so a failed one rejects.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   It takes no argument, because the client already holds its configuration.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The contract forbids resolving for a server that never became ready.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment states when the promise settles.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   launch is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   launch is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   launch is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   launch is a function type and holds no state, handle or task.
   */
  launch: () => Promise<void>;

  /**
   * Refuse every later restart and stop raising editor messages.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Retiring comes before stopping, so a connection that closes meanwhile
   *   cannot start the server again.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   It is synchronous and separate from stop, because it needs no answer.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Restarts are refused by state and not by timing.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment names both effects.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   retire is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   retire is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   retire is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   retire is a function type and holds no state, handle or task.
   */
  retire: () => void;

  /**
   * The start in progress, also one repeated after a crash; otherwise
   * undefined.
   */
  readonly starting: Promise<void> | undefined;

  /**
   * Stop a ready server. For one that is still starting this rejects, and only
   * causes its process to be ended.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The contract records what the language-client library does in each state.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   One operation ends a server; the registry decides how long to wait for it.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The rejection of a starting client is stated instead of hidden.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   The comment separates the outcome of a ready server from a starting one.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   stop is a function type and opens no file or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   stop is a function type with no computation to cost.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   stop is a function type; its implementation owns any reuse.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   stop is a function type and holds no state, handle or task.
   */
  stop: () => Promise<void>;
};
