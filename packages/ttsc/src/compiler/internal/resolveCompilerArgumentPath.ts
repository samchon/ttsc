import path from "node:path";

/**
 * Resolve a compiler argument against the command's working directory (#3549).
 * Both separators work even in nested response files. Only config files expand
 * `${configDir}`. Keep native directory entries and the base directory
 * literal.
 *
 * @evidence contracts/common.md#principled-implementation TypeScript-Go resolves command path operands from the original working directory after folding separators.
 * @evidence contracts/common.md#clear-and-simple-design Response inspection, selection and emit use one path conversion without changing the forwarded command.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No probing or guessing between alternative spellings.
 * @evidence contracts/common.md#meaningful-documentation The summary distinguishes command syntax from config templates and native names.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution follows separator conversion on the operand alone.
 * @evidence contracts/performance.md#efficient-algorithms Replacement and native resolution take linear work in the path text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work One lexical conversion reads no shared state.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No paths or handles are retained.
 */
export function resolveCompilerArgumentPath(
  cwd: string,
  value: string,
): string {
  return path.resolve(cwd, value.replaceAll("\\", "/"));
}
