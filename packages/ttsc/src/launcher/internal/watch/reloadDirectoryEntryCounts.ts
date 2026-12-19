import path from "node:path";

/**
 * Whether an immediate entry of a reload directory can change the selection
 * that directory decides.
 *
 * @param entries The folded names that count there, or undefined when every
 *   entry does.
 * @param location The entry's path, as an event names it.
 * @evidence contracts/common.md#principled-implementation The contributor that resolved through the directory names what it probed; nothing else there can win a resolution.
 * @evidence contracts/common.md#clear-and-simple-design One membership question shared by classification and attribution.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No file extension or known tool name stands in for a probed name.
 * @evidence contracts/common.md#meaningful-documentation The prose defines the entry and both forms of the names.
 * @evidence contracts/portability.md#os-neutral-implementation Node splits the native path; the folded names admit every case spelling.
 * @evidence contracts/performance.md#efficient-algorithms One set lookup.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure question without shared preparation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function reloadDirectoryEntryCounts(
  entries: ReadonlySet<string> | undefined,
  location: string,
): boolean {
  return (
    entries === undefined || entries.has(path.basename(location).toLowerCase())
  );
}
