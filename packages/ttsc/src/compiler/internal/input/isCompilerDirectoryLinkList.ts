/**
 * Check that a recorded list of directory links follows the directory names in
 * the same listing. A missing list carries no link information (#3551).
 *
 * @evidence contracts/common.md#principled-implementation A linked directory occurs among the observed directory names in listing order.
 * @evidence contracts/common.md#clear-and-simple-design The native decoder, graph merger and watch baseline validator share one ordered subset check.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each link must match its own listed entry. Missing, malformed and sparse lists fail.
 * @evidence contracts/common.md#meaningful-documentation The comment states the ordering and absence rules.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Exact recorded names are compared in their supplied order without parsing paths.
 * @evidence contracts/performance.md#efficient-algorithms A single cursor consumes matching names without copying or sorting either list.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This validates one supplied pair and makes no observations of its own.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No input is retained.
 */
export function isCompilerDirectoryLinkList(
  directories: readonly string[],
  links: unknown,
): links is string[] {
  if (!Array.isArray(links) || links.length > directories.length) return false;
  if (links.length === 0) return true;
  let next = 0;
  for (const name of directories)
    if (name === links[next] && ++next === links.length) return true;
  return false;
}
