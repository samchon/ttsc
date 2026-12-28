import type { BunLikeBuild } from "./BunLikeBuild";

/**
 * Tell which delivered paths belong to Bun's `BuildConfig.files` map.
 *
 * Bun keeps a relative key relative in the `onLoad` path, so relative and
 * absolute spellings and dot segments compare exactly. On Windows it equates
 * separators and the case of a drive letter, but not the case of a name. No
 * path is resolved against the working directory, so `process.chdir()` cannot
 * change ownership. A file system identity is broader and would keep real disk
 * files from their transform.
 *
 * @param files The map of the build, if it has one.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The rule is the equivalence Bun applies to its own keys, not one of the file system.
 * @evidence contracts/common.md#clear-and-simple-design One normalized spelling serves the keys and each delivered path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is resolved or folded beyond what Bun equates.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is equal, what is not and why a wider rule fails.
 * @evidence contracts/portability.md#os-neutral-implementation The platform is a parameter, so every system can judge both rules.
 * @evidence contracts/performance.md#efficient-algorithms The keys are indexed once, and a path costs one normalization and one lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work One index serves every delivery of the build.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The index holds the keys alone, for as long as the build keeps the matcher.
 */
export function createBunMemoryFileMatcher(
  files: NonNullable<BunLikeBuild["config"]>["files"],
  platform: NodeJS.Platform = process.platform,
): (file: string) => boolean {
  if (files === undefined) return () => false;
  const spell = (file: string): string =>
    platform === "win32"
      ? file
          .replace(/\\/g, "/")
          .replace(/^[a-z]:/i, (drive) => drive.toLowerCase())
      : file;
  const owned = new Set(Object.keys(files).map(spell));
  return (file) => owned.has(spell(file));
}
