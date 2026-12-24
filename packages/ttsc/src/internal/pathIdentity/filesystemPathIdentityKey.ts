import path from "node:path";

/**
 * Key an absolute, already normalized path for comparison, without asking the
 * filesystem.
 *
 * Only the Windows volume root is folded, because the letter case of a drive or
 * of a share never distinguishes a volume. Every name below it keeps its case:
 * whether a directory distinguishes case is a fact about that directory, which
 * {@link createFilesystemPathIdentityContext} observes and an OS name cannot
 * establish. The key of a physical path is therefore the key that context gives
 * it, and the key of a lexical spelling proves only that equal keys name one
 * location.
 *
 * @param location An absolute path without redundant separators or dot names.
 * @param platform Path semantics; defaults to the host platform.
 * @evidence contracts/common.md#principled-implementation Only the volume root is folded, whose case identifies nothing; names keep the spelling their producer observed.
 * @evidence contracts/common.md#clear-and-simple-design One function writes the key for the identity context and for every caller that already holds a physical or lexical path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No directory's case policy is guessed from an OS default.
 * @evidence contracts/common.md#meaningful-documentation The comment states the input's form, why only the root folds and what equal keys prove.
 * @evidence contracts/portability.md#os-neutral-implementation The platform selects the root grammar, and drive and UNC roots follow the same rule.
 * @evidence contracts/performance.md#efficient-algorithms A POSIX path is returned as it is. A drive path changes at most its first letter; another Windows root is parsed.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The function keeps no answer; its callers own their memos.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
 */
export function filesystemPathIdentityKey(
  location: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32") return location;
  if (location[1] === ":" && location[2] === "\\") {
    const drive = location[0]!.toLowerCase();
    return drive === location[0] ? location : drive + location.slice(1);
  }
  const { root } = path.win32.parse(location);
  return root.toLowerCase() + location.slice(root.length);
}
