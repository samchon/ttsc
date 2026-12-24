import type { CompilerTarget } from "./CompilerTarget";

/**
 * The compiler line that a version text belongs to.
 *
 * It stands apart from {@link CompilerTarget}, whose other members need the Go
 * tools: a build by the installed compiler alone asks only for the line.
 *
 * @evidence contracts/common.md#principled-implementation The line is the unit at which the shim API is audited, and the version text alone decides it.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds the mapping and the line it falls back to; reading a version and building for a line stay with CompilerTarget.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No project, plugin or fixture name selects a line; only the compiler version does.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why the mapping is separate from its largest consumer.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace performs no native operation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace declaration executes nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The namespace declaration coordinates no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace declaration retains nothing.
 */
export namespace CompilerLine {
  /** The newest supported line, which a newer installed line falls back to. */
  export const NEWEST: CompilerTarget.Line = "7.1";

  /**
   * The line a compiler version belongs to, and whether that version is newer
   * than every supported line. A version without a readable major.minor maps to
   * 7.1.
   *
   * @evidence contracts/common.md#principled-implementation Reads the leading major.minor of a semver-shaped version, so a prerelease such as 7.1.0-dev.20261019.1 maps to its own line; versions before 7.1 fail, and any later line is newer than the newest target.
   * @evidence contracts/common.md#clear-and-simple-design One pure mapping serves both the manifest and the custom-binary version source.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable text maps to the shipped 7.1 target instead of being guessed.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the prerelease, newer-line and unreadable cases.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The mapping reads its argument only.
   * @evidence contracts/performance.md#efficient-algorithms One anchored regular-expression match over the version text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The pure mapping coordinates no shared work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The mapping retains nothing.
   */
  export function of(version: string): {
    line: CompilerTarget.Line;
    newer: boolean;
  } {
    const match = /^\s*(?:Version\s+)?(\d+)\.(\d+)/.exec(version);
    if (match === null) return { line: NEWEST, newer: false };
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (major < 7 || (major === 7 && minor < 1))
      throw new Error(
        `ttsc requires TypeScript 7.1 or later. Found ${version}.`,
      );
    return { line: NEWEST, newer: major > 7 || minor > 1 };
  }
}
