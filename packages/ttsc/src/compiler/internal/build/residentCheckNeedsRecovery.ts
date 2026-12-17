/**
 * A failing resident check needs a second compiler pass only when it did not
 * already report the loaded Program's diagnostics.
 *
 * The watch writes `recovery check` when this is true and debug input
 * reporting is on. An acknowledged report, including a sibling configuration
 * error beside a finished type check, is not run again.
 */
export function residentCheckNeedsRecovery(
  status: number,
  typeScriptDiagnosticsReported: boolean | undefined,
): boolean {
  return status !== 0 && typeScriptDiagnosticsReported !== true;
}
