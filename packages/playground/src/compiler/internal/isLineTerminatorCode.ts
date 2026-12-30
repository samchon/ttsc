/**
 * Whether a UTF-16 code unit is an ECMAScript line terminator (`\n`, `\r`,
 * `U+2028`, or `U+2029`).
 *
 * @evidence contracts/common.md#principled-implementation Matches the exact four ECMAScript LineTerminator code units without intermediate string or array allocations.
 * @evidence contracts/common.md#clear-and-simple-design Shared zero-allocation predicate consumed by both lineColumnOf and mapDiagnostic.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the ECMAScript specification constants directly without consumer or locale exceptions.
 * @evidence contracts/common.md#meaningful-documentation Native prose names all four code units under the documentation skill.
 */
export function isLineTerminatorCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}
