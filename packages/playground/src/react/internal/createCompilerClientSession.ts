import type { ICompilerService } from "../../structures/ICompilerService";

/**
 * Narrow transport contract consumed by {@link createCompilerClientSession}.
 *
 * Matches the subset of tgrid's `WorkerConnector` used by the browser client so
 * generation fencing and close-once semantics are unit-tested without mutating
 * `WorkerConnector.prototype`.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors the three WorkerConnector operations required to connect, obtain the typed driver and close the Worker.
 * @evidence contracts/common.md#clear-and-simple-design Isolates transport instantiation from connection-generation state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production binds real WorkerConnector instances while tests supply plain fake objects without prototype monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the boundary and why it exists under the documentation skill.
 */
export interface ICompilerConnector {
  /** Open the Worker connection within the given timeout in milliseconds. */
  connect(workerUrl: string, options?: { timeout?: number }): Promise<void>;

  /** Return the typed RPC driver after {@link connect} succeeds. */
  getDriver(): ICompilerService;

  /** Close the Worker connection and release its transport resources. */
  close(): Promise<void>;
}

/**
 * Own connection-generation caching and fencing over an injectable connector
 * factory.
 *
 * One connection generation owns its cached promise and connector. A reset
 * invalidates that generation before awaiting it, so a late settlement or
 * rejection cannot replace a newer connection or clear its cache.
 *
 * @evidence contracts/common.md#principled-implementation Identity-checked failure eviction and invalidation-before-await prevent stale settlements from replacing a newer generation; close sharing guarantees each connector closes at most once.
 * @evidence contracts/common.md#clear-and-simple-design Separates generation ownership from WorkerConnector construction so the state machine runs cleanly in Node unit tests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the explicit connect timeout and propagates real failures without inventing synthetic drivers.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain generation ownership and invalidation ordering under the documentation skill.
 */
export function createCompilerClientSession(
  createConnector: () => ICompilerConnector,
  workerUrl: string,
): {
  connect(): Promise<ICompilerService>;
  reset(): Promise<void>;
} {
  type Connection = {
    connector: ICompilerConnector;
    close(): Promise<void>;
    promise: Promise<ICompilerService>;
  };
  let current: Connection | null = null;

  return {
    connect(): Promise<ICompilerService> {
      if (current) return current.promise;
      const connector = createConnector();
      let closePromise: Promise<void> | null = null;
      const connection = {} as Connection;
      current = connection;
      connection.connector = connector;
      connection.close = () =>
        (closePromise ??= Promise.resolve()
          .then(() => connector.close())
          .catch(() => {}));
      connection.promise = Promise.resolve()
        .then(() => connector.connect(workerUrl, { timeout: 60_000 }))
        .then(() => connector.getDriver())
        .catch(async (error: unknown) => {
          if (current === connection) {
            current = null;
            await connection.close();
          }
          throw error;
        });
      return connection.promise;
    },
    async reset(): Promise<void> {
      const invalidated = current;
      current = null;
      if (!invalidated) return;
      try {
        await invalidated.promise;
      } catch {
        // A rejected connection never became usable.
      }
      await invalidated.close();
    },
  };
}
