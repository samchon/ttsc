/**
 * How to start a resident compiler or plugin host for a watch session.
 *
 * The worker receives these options once. A shared plugin host can also
 * receive project arguments in a {@link ResidentCheckRequest}.
 *
 * @evidence contracts/common.md#principled-implementation The session knows which host it starts and whether that host compares file lists. The worker needs this decision before the first reply.
 * @evidence contracts/common.md#clear-and-simple-design One optional capability controls comparison in the worker without changing native arguments or the environment.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The worker need not infer protocol support from an executable name or a sample reply.
 * @evidence contracts/common.md#meaningful-documentation The comments identify the startup inputs and who compares lists when the capability is absent.
 * @evidence contracts/portability.md#os-neutral-implementation The executable and cwd are native paths, argv remains separate strings, and environment names retain the supplying boundary's native identity policy.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface ResidentCheckProcessOptions {
  /** Full argv of the host, including any subcommand. */
  args: readonly string[];

  /** Absolute path of the native check host executable. */
  binary: string;

  /** Working directory the sidecar resolves project-relative paths from. */
  cwd: string;

  /**
   * Complete environment of the sidecar. It is passed verbatim rather than
   * merged, so the caller decides which inherited ttsc variables survive.
   */
  env: NodeJS.ProcessEnv;

  /**
   * The host marks unchanged file lists itself. By default the worker
   * compares full lists for plugins that may repeat them (#3531).
   */
  programFilesUnchanged?: boolean;
}
