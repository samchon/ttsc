import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";

/**
 * The recorded hashes and signatures a capture's first project walk may reuse
 * from the project's last accepted generation (samchon/ttsc#2163).
 *
 * That generation proved each hash under its signature. A file whose separable
 * metadata still matches one carries the same bytes, so an edit costs the
 * capture a read of what it changed rather than of the whole project. Keys are
 * project-relative, so they compare only under the same project root and the
 * same case rule; anything else walks without inherited proofs.
 *
 * @evidence contracts/common.md#principled-implementation The walker still decides per file, by separable metadata against the current clock reference, whether an inherited signature stands for content; this only selects which record it may consult.
 * @evidence contracts/common.md#clear-and-simple-design One predicate names the two conditions under which project keys mean the same files.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A generation without proven signatures, or under another root or case rule, lends nothing.
 * @evidence contracts/common.md#meaningful-documentation The summary states what is inherited, what still decides reuse and when nothing is.
 * @evidence contracts/portability.md#os-neutral-implementation The case rule comes from the compiler's reported policy, never from the operating system's name.
 * @evidence contracts/performance.md#efficient-algorithms Constant work: two comparisons and a borrowed reference.
 * @evidence contracts/performance.md#reuse-equivalent-work A capture reads only the files whose signatures moved since the last accepted generation, instead of every project file.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Returns references to the generation's own records; it copies and retains nothing.
 */
export function inheritedProjectWalkProof(
  /** The project's last accepted generation, if any. */
  inherited: TtscCachedProjectTransform | undefined,
  /** Root of the walk about to run. */
  projectRoot: string,
  /** Case rule the walk about to run compares keys under. */
  useCaseSensitiveFileNames: boolean | undefined,
):
  | { hashes: Record<string, string>; signatures: Record<string, string> }
  | undefined {
  return inherited !== undefined &&
    inherited.inputSignatures !== undefined &&
    inherited.projectRoot === projectRoot &&
    inherited.membershipPolicy.useCaseSensitiveFileNames ===
      useCaseSensitiveFileNames
    ? { hashes: inherited.inputHashes, signatures: inherited.inputSignatures }
    : undefined;
}
