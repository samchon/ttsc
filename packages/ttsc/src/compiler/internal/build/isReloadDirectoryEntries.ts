import path from "node:path";

/**
 * Whether a published value names single entries of reload directories, or is
 * absent. A path in place of a name would observe another directory.
 *
 * @evidence contracts/common.md#principled-implementation Both launchers admit exactly the shape the native peers publish, before any name reaches the filesystem.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves the compiler and the language-server launcher.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A malformed member is rejected instead of being read as a directory that counts whole.
 * @evidence contracts/common.md#meaningful-documentation The prose states the accepted values and why a path is refused.
 * @evidence contracts/portability.md#os-neutral-implementation Node's native path rules decide what one name is on each host.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the published names.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure predicate without shared preparation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function isReloadDirectoryEntries(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.values(value).every(
        (names) =>
          Array.isArray(names) &&
          names.every(
            (name) =>
              typeof name === "string" &&
              name !== "" &&
              name !== "." &&
              name !== ".." &&
              !name.includes("\0") &&
              path.basename(name) === name,
          ),
      ))
  );
}
