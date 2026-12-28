/** What the watch asks of the system. */
export interface IEvidenceBenchmarkProcessWatchHost {
  /** Whether the runner still runs. */
  ownerRuns(): boolean;

  /** Whether the process with the target's id still runs. */
  targetRuns(): boolean;

  /** Ends the target with its descendants. The next look tells a refusal. */
  endTarget(): void;

  /** Whether a path exists. */
  exists(path: string): boolean;

  /**
   * Removes a file or directory, or throws while it cannot. A missing one is no
   * error.
   */
  remove(path: string): void;
}

/** Decides when a benchmark process and its copied login must end. */
export class EvidenceBenchmarkProcessWatch {
  /** Looks after the end of the runner until the watch gives up. */
  static readonly LOOKS: number;

  /**
   * Whether a probed id can still be the runner or its target.
   *
   * Both belong to the user of the monitor, who may signal them. An id that
   * refuses the signal went to a process of another user after their end.
   *
   * @param probe Answer of `probeLocalProcess`.
   */
  static runs(probe: {
    result: "present" | "absent" | "unknown";
    errorCode?: string;
  }): boolean;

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
   * Once the runner ended, every look ends a target that still runs and removes
   * every copy, so a refusal is tried again.
   *
   * @returns Whether nothing is left to watch, or the watch gives up.
   */
  check(): boolean;
}
