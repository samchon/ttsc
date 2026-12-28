/** What the watch asks of the system. */
export interface IEvidenceBenchmarkProcessWatchHost {
  /** Whether the runner still runs. */
  ownerRuns(): boolean;

  /** Whether the process with the target's id still runs. */
  targetRuns(): boolean;

  /** Ends the target with its descendants. */
  endTarget(): void;

  /** Whether a path exists. */
  exists(path: string): boolean;

  /** Removes a file or directory. A missing one is no error. */
  remove(path: string): void;
}

/** Decides when a benchmark process and its copied login must end. */
export class EvidenceBenchmarkProcessWatch {
  /**
   * @param copies Absolute paths that hold the copied login, removed in order.
   * @param host System that answers and acts.
   */
  constructor(
    copies: readonly string[],
    host: IEvidenceBenchmarkProcessWatchHost,
  );

  /**
   * Looks once at both processes and acts if the runner ended.
   *
   * @returns Whether nothing is left to watch.
   */
  check(): boolean;
}
