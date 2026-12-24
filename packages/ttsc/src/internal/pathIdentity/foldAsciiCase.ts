/**
 * Fold the ASCII letters of a name, the one case equivalence that the read-only
 * probes of a directory observe.
 *
 * Native tables decide the case of other letters and differ between volumes, so
 * those keep their spelling. Call this only for a directory whose insensitivity
 * was observed or reported.
 *
 * @param value A name, or a path whose directories all ignore case.
 * @evidence contracts/common.md#principled-implementation The probes compare ASCII letters, so only their equivalence is known; other letters are left distinct.
 * @evidence contracts/common.md#clear-and-simple-design One function states the equivalence for the probes, the identity context and the hosts that fold a reported name.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No Unicode equivalence is assumed.
 * @evidence contracts/common.md#meaningful-documentation The comment states the limit and who may call it.
 * @evidence contracts/portability.md#os-neutral-implementation The caller's observed policy decides whether to fold; no OS name is read here.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the name.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The function keeps no answer.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}
