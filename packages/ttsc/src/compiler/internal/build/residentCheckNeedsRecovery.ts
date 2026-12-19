/**
 * A failing resident check needs a second compiler pass only when it did not
 * already report the loaded Program's diagnostics.
 *
 * The watch writes `recovery check` when this is true and debug input reporting
 * is on. An acknowledged report, including a sibling configuration error beside
 * a finished type check, is not run again.
 *
 * @evidence contracts/common.md#principled-implementation The host states whether it reported the Program, so recovery follows that statement and not the exit status alone.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves the watch and its debug record.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing statement counts as not reported, which checks again rather than hiding an error.
 * @evidence contracts/common.md#meaningful-documentation The comment names the second pass and the case that avoids it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation No path or process is involved.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Two scalar comparisons.
 * @evidence contracts/performance.md#reuse-equivalent-work A type check the resident host finished is not repeated by the compiler.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
 */
export function residentCheckNeedsRecovery(
  status: number,
  typeScriptDiagnosticsReported: boolean | undefined,
): boolean {
  return status !== 0 && typeScriptDiagnosticsReported !== true;
}
