import path from "node:path";

/**
 * The members that get a watch of their own where directory watches can lose
 * events without notice, as on macOS without the `fsevents` package.
 *
 * Each such watch holds an open file for as long as the session lasts. One for
 * every member of a large Program used up the files a process may open, and then
 * the build could open none either (samchon/ttsc#2962). So the project's own
 * files get one, up to a limit that leaves room for the build. An installed
 * package is not edited in place; an install moves its directories.
 *
 * @param members The Program's members by path key.
 * @param limit How many get a watch.
 * @evidence contracts/common.md#principled-implementation The second source serves edits, which concern the project's own files, and its size follows from the files a process may open instead of from the Program.
 * @evidence contracts/common.md#clear-and-simple-design One pass selects; the topology opens the watches.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The directories of the members left out stay watched, so nothing depends on this selection alone.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a watch costs and why installed files get none.
 * @evidence contracts/portability.md#os-neutral-implementation Path components are split at the native separator.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the members, which ends at the limit.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The topology keeps the result while its members stand.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds at most `limit` entries and passes to the caller.
 */
export function secondSourceMembers(
  members: ReadonlyMap<string, string>,
  limit: number = MEMBER_WATCH_LIMIT,
): Map<string, string> {
  const selected = new Map<string, string>();
  for (const [key, file] of members) {
    if (selected.size >= limit) break;
    if (!file.split(path.sep).includes("node_modules")) selected.set(key, file);
  }
  return selected;
}

/** Less than half of the files macOS lets a process open by default. */
const MEMBER_WATCH_LIMIT = 4_096;
