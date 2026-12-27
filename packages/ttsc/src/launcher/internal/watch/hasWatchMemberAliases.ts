/**
 * Decide whether a membership change needs full spelling selection.
 *
 * @param listed Key of each spelling reported by the compiler.
 * @param files Winning spelling per key after positional inputs.
 * @param reloadFiles Config and response spellings retained across listings.
 * @evidence contracts/common.md#principled-implementation A shared key must retain the spelling of a surviving owner when the winning spelling leaves.
 * @evidence contracts/common.md#clear-and-simple-design Membership revision consults one decision made when resolving a full topology.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The decision uses resolved watch keys and exact spellings.
 * @evidence contracts/common.md#meaningful-documentation Documents the direction of each mapping and the decision the caller needs.
 * @evidence contracts/portability.md#os-neutral-implementation The owning watch determines which paths share keys on each volume.
 * @evidence contracts/performance.md#efficient-algorithms The lookup work is linear in the number of distinct listed spellings.
 * @evidence contracts/performance.md#reuse-equivalent-work Each lookup uses existing path keys without consulting the filesystem.
 * @evidence contracts/performance.md#bound-retention-and-release-resources No index survives the call.
 */
export function hasWatchMemberAliases(
  listed: ReadonlyMap<string, string>,
  files: ReadonlyMap<string, string>,
  reloadFiles: ReadonlyMap<string, string>,
): boolean {
  // Only one spelling can win a key. Every other listed spelling loses
  // this comparison, including one displaced by a positional argument.
  for (const [location, key] of listed) {
    if (files.get(key) !== location) return true;
    // A compiler winner may itself have displaced a config or response file.
    const pinned = reloadFiles.get(key);
    if (pinned !== undefined && pinned !== location) return true;
  }
  return false;
}
