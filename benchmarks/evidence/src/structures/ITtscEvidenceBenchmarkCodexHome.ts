/** Codex home that one benchmark process reads, with the login it copied. */
export interface ITtscEvidenceBenchmarkCodexHome {
  /** Absolute path for `CODEX_HOME`. */
  path: string;

  /**
   * Absolute paths that a release removes, in this order.
   *
   * Empty for an adopted home of the operator. The process monitor removes them
   * if the runner ends before it can.
   */
  copies: readonly string[];

  /** Removes the copies. A second call finds nothing and does nothing. */
  release(): void;
}
