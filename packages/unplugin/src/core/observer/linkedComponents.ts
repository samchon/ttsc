import fs from "node:fs";
import path from "node:path";

/**
 * Return the linked directory components between `root` and `file`.
 *
 * Retargeting a symlink or junction moves every path beneath it without an
 * event on those paths, so each link along the way must be tracked in its own
 * right. Cache only the link classification. A null result stops the walk
 * at an absent component. An unreadable component returns undefined so
 * the observer keeps fallback coverage.
 * The observer resolves each shared link's target separately.
 *
 * @evidence contracts/common.md#principled-implementation The component walk stays lexically inside the root and inspects ancestor links. ENOENT and ENOTDIR end the reachable path. Any other failure leaves its topology unknown.
 * @evidence contracts/common.md#clear-and-simple-design The caller shares link classifications and owns target resolution.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Native lstat determines links. Failed observations stop the walk.
 * @evidence contracts/common.md#meaningful-documentation The prose explains link retargeting, memo ownership, and the stopping condition that keeps the walk bounded by path depth.
 * @evidence contracts/portability.md#os-neutral-implementation OS-neutral component traversal uses native relative/absolute boundaries, lstat link classification, and the caller's directory-policy key, rather than guessing links from names or separators.
 * @evidence contracts/performance.md#efficient-algorithms Each ancestor up to the first failed observation costs path construction, a policy key and a lookup. Only an uncached component needs lstat.
 * @evidence contracts/performance.md#reuse-equivalent-work A shared memo reuses each component classification until the observer invalidates it on a topology or ownership change.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The observer clears the memo of traversed components on removal and disposal. The walk retains no handles.
 */
export function linkedComponents(
  file: string,
  root: string,
  cached: Map<string, boolean | null>,
  keyOf: (file: string) => string,
): string[] | undefined {
  const relative = path.relative(root, file);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return [];
  const output: string[] = [];
  let current = path.resolve(root);
  for (const component of relative.split(path.sep).slice(0, -1)) {
    current = path.join(current, component);
    const key = keyOf(current);
    let linked = cached.get(key);
    if (linked === undefined) {
      try {
        linked = fs.lstatSync(current).isSymbolicLink();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
        linked = null;
      }
      cached.set(key, linked);
    }
    if (linked === null) break;
    if (linked) output.push(current);
  }
  return output;
}
