import path from "node:path";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";

/**
 * The directory whose recursive watch can stand for a watch on `directory`: the
 * outermost `node_modules` above it, or else its own package directory
 * (samchon/ttsc#2331).
 *
 * Either one holds a bounded set of installed or authored packages. A root that
 * contains the project is refused, because it is the workspace or a machine
 * directory such as the user's home.
 *
 * @param directory Physical path of a directory outside the project.
 * @param project Physical path of the project root, when there is one.
 * @param packages Memo of package probes, shared by the directories of one
 *   tracker.
 * @evidence contracts/common.md#principled-implementation A dependency's declarations live below one install or package directory, so that directory's recursive watch hears every change to them.
 * @evidence contracts/common.md#clear-and-simple-design One upward walk finds either root.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a bounded root the answer is undefined, and the caller keeps its limit.
 * @evidence contracts/common.md#meaningful-documentation The summary names both roots and why a root containing the project is refused.
 * @evidence contracts/portability.md#os-neutral-implementation The filesystem view's path grammar parses the physical path.
 * @evidence contracts/performance.md#efficient-algorithms One step per ancestor and at most one probe for each.
 * @evidence contracts/performance.md#reuse-equivalent-work Directories of one package share the memoized probes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The memo belongs to the caller.
 */
export function coveringWatchRoot(
  directory: string,
  project: string | undefined,
  packages: Map<string, boolean>,
  filesystem: TtscTransformFilesystemOperations,
): string | undefined {
  const paths =
    (filesystem.platform ?? process.platform) === "win32"
      ? path.win32
      : path.posix;
  const containsProject = (root: string): boolean => {
    if (project === undefined) return false;
    const relative = paths.relative(root, project);
    return (
      relative !== ".." &&
      !relative.startsWith(`..${paths.sep}`) &&
      !paths.isAbsolute(relative)
    );
  };
  let installed: string | undefined;
  let owner: string | undefined;
  for (
    let current = directory, parent = paths.dirname(current);
    parent !== current && !containsProject(current);
    current = parent, parent = paths.dirname(current)
  ) {
    if (paths.basename(current) === "node_modules") installed = current;
    if (owner !== undefined || installed !== undefined) continue;
    let named = packages.get(current);
    if (named === undefined) {
      named = filesystem.exists(paths.join(current, "package.json"));
      packages.set(current, named);
    }
    if (named) owner = current;
  }
  return installed ?? owner;
}
