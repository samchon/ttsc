import path from "node:path";

/**
 * Whether a relative path leads from the root of Farm to `location`, which Farm
 * requires of every watch file. None leads to another Windows drive.
 *
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The relative path itself tells: it stays absolute where the two share no root.
 * @evidence contracts/common.md#clear-and-simple-design One relative path answers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No drive letter is compared.
 * @evidence contracts/common.md#meaningful-documentation The summary names whose requirement it is and the one case that has no such path.
 * @evidence contracts/portability.md#os-neutral-implementation The path rules of the given system are used explicitly, so every system can judge both.
 * @evidence contracts/performance.md#efficient-algorithms The cost follows the text of the two paths.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work One question per root.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function farmRelates(
  root: string,
  location: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const paths = platform === "win32" ? path.win32 : path.posix;
  return !paths.isAbsolute(paths.relative(root, location));
}
