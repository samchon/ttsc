/**
 * Resolved paths returned after workspace preparation.
 *
 * The stage directory is renamed to `root` before the installation, because
 * pnpm writes junctions with absolute targets on Windows. A failure afterwards
 * removes `root`, so callers never receive a partial workspace (#3679).
 */
export interface ITtscEvidenceBenchmarkWorkspaceResult {
  /** Final run directory containing records and workspace. */
  root: string;

  /** Prepared nested project used by the measured agent. */
  workspace: string;
}
