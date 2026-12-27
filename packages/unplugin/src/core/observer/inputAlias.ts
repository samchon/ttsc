import fs from "node:fs";

/**
 * Choose coverage for the last component of an input (#3350).
 *
 * A symbolic link needs a target watch. A dangling link, a multiply linked file
 * or unavailable metadata needs the bounded poll. An ordinary name or an absent
 * leaf relies on its directory.
 *
 * @evidence contracts/common.md#principled-implementation A target watch hears edits through a symbolic link. Other hard links can write the same inode outside that watch. Failed target lookup cannot establish coverage.
 * @evidence contracts/common.md#clear-and-simple-design The observer owns subscriptions and compares this classification when an event can change coverage.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only an absent component permits a failed lookup to rely on parent notifications.
 * @evidence contracts/common.md#meaningful-documentation The prose gives all three coverage decisions and their causes.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat identifies links including junctions. The following stat gives the target's kind and link count.
 * @evidence contracts/performance.md#efficient-algorithms One lstat and only for a link one target stat incur native path resolution without reading bytes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller asks for current coverage when existing metadata cannot establish it.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Both synchronous operations return without keeping handles.
 */
export function inputAlias(file: string): "symbolic" | "poll" | undefined {
  try {
    const leaf = fs.lstatSync(file, { throwIfNoEntry: false });
    if (leaf === undefined) return undefined;
    const linked = leaf.isSymbolicLink();
    const target = linked ? fs.statSync(file) : leaf;
    if (target.isFile() && target.nlink > 1) return "poll";
    return linked ? "symbolic" : undefined;
  } catch {
    return "poll";
  }
}
