/**
 * Request JavaScript even when a dependency enables noEmitOnError. The caller
 * supplies runtimeCompilerArgs without forwarded flags and sets
 * skipDiagnosticsCheck to request noCheck. An entry still requires status 0.
 *
 * @evidence contracts/common.md#principled-implementation The last boolean assignment overrides the project option for both producers. Only successful builds can enter the shared store.
 * @evidence contracts/common.md#clear-and-simple-design Both callers supply their lowered flags so the entry can reuse its effective option reader.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler receives the same option in both roles. The cache still compares the complete request and validates its inputs.
 * @evidence contracts/common.md#meaningful-documentation The caller owns noCheck and the entry failure gate.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The helper only appends fixed compiler tokens.
 * @evidence contracts/performance.md#efficient-algorithms Appending two arguments to a copy takes linear time and space in the argument count.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each caller already lowered the arguments once for its project.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The output belongs to the caller and no state persists.
 */
export function runtimeDependencyArgs(lowered: readonly string[]): string[] {
  return [...lowered, "--noEmitOnError", "false"];
}
