/**
 * The version that a package manifest names, or `"0"` when the manifest cannot
 * be read or names none.
 *
 * Metro asks for the cache key once, before it transforms anything. A key that
 * threw over an unreadable manifest would end a build that needs nothing from
 * that file.
 *
 * @param read Loads the manifest, and may throw.
 * @evidence contracts/common.md#principled-implementation The version is the manifest's own member; a manifest without one gives a fixed word that no release has.
 * @evidence contracts/common.md#clear-and-simple-design One function owns the answer for a manifest that is there and for one that is not.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The fallback claims no release, and the key still carries the options, the configs and the epoch of the snapshot.
 * @evidence contracts/common.md#meaningful-documentation The prose states the fallback and why a failure must not leave this function.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It interprets no path; the caller loads the manifest through Node.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One member is read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Metro asks once for each run, and Node keeps the loaded manifest.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains nothing.
 */
export function manifestVersion(read: () => unknown): string {
  try {
    return (read() as { version?: string }).version ?? "0";
  } catch {
    return "0";
  }
}
