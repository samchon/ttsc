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
  /** Start the server. Settles once it is ready or cannot become ready. */
  launch: () => Promise<void>;

  /** Refuse every later restart and stop raising editor messages. */
  retire: () => void;

  /**
   * The start in progress, also one repeated after a crash; otherwise
   * undefined.
   */
  readonly starting: Promise<void> | undefined;

  /**
   * Stop a ready server. For one that is still starting this rejects, and only
   * causes its process to be ended.
   */
  stop: () => Promise<void>;
};
