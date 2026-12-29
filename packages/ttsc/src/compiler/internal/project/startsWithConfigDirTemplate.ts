/**
 * Match the case-insensitive `${configDir}` prefix TypeScript-Go uses before
 * substituting the final consuming config's directory.
 *
 * @evidence contracts/common.md#principled-implementation Comparing the leading eleven-character prefix case-insensitively matches TypeScript-Go's substitution rule without modifying the remainder.
 * @evidence contracts/common.md#clear-and-simple-design Single-purpose prefix predicate shared by `ttsc` and `@ttsc/unplugin`, while `resolveCompilerOptionPath` owns substitution and native anchoring.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recognizes TypeScript's documented template token rather than a fixture-specific string.
 * @evidence contracts/common.md#meaningful-documentation States prefix and case-insensitivity semantics without claiming path validation.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string prefix check with no filesystem access.
 * @evidence contracts/performance.md#efficient-algorithms Slices and lowercases at most eleven characters, independent of target path length.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure constant-time predicate; nothing worth caching.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or handle.
 */
export function startsWithConfigDirTemplate(target: string): boolean {
  return target.slice(0, TEMPLATE.length).toLowerCase() === TEMPLATE;
}

const TEMPLATE = "${configdir}";
