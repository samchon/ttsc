/**
 * Write a path as the in-memory filesystem names its files.
 *
 * Backslashes become slashes, `.` and empty segments are dropped, and `..`
 * takes the segment before it away. The answer is absolute, so two paths name
 * one file exactly when their answers are equal. An empty path is the root.
 *
 * @evidence contracts/common.md#principled-implementation The virtual tree has no links, so removing a parent segment names the same place as walking it does, and `..` above the root stays at the root as in POSIX.
 * @evidence contracts/common.md#clear-and-simple-design One function gives the filesystem its keys and everyone else the way to compare with them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every segment is read by its meaning; no spelling of a known path is treated apart, and case stays significant.
 * @evidence contracts/common.md#meaningful-documentation The native prose lists each change and says what an equal answer means.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the characters and one over the segments.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A path is a short text, and keeping answers would cost more than making one.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function returns a text and holds nothing.
 */
export function normalizeVirtualPath(path: string): string {
  const stack: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") stack.pop();
    else stack.push(segment);
  }
  return "/" + stack.join("/");
}
