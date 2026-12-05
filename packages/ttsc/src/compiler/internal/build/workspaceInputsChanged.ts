import crypto from "node:crypto";
import fs from "node:fs";

/**
 * Tell whether any consulted workspace ownership input no longer matches what
 * the check observed.
 *
 * Each observation is re-taken the way the host took it: a `sha256:` digest by
 * reading and hashing the file, any other observation by a stat that yields
 * `file`, `directory`, `other`, `missing` or `unavailable`.
 *
 * @evidence contracts/common.md#principled-implementation A digest is compared against the bytes now on disk, not metadata, and a kind against the current stat, matching how the host recorded each.
 * @evidence contracts/common.md#clear-and-simple-design One predicate re-observes a host's record without knowing which ownership decision consulted each path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure other than absence re-observes as unavailable instead of being treated as unchanged.
 * @evidence contracts/common.md#meaningful-documentation The comment states how each observation spelling is re-taken.
 * @evidence contracts/portability.md#os-neutral-implementation Node's stat and read APIs classify the native path the host reported on every OS.
 * @evidence contracts/performance.md#efficient-algorithms Each path costs one stat or one read of a small manifest or config file, stopping at the first difference.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call must observe the current filesystem.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Reads hold one file's bytes at a time and synchronous calls leave no handle open.
 */
export function workspaceInputsChanged(
  inputs: Readonly<Record<string, string>>,
): boolean {
  for (const [file, observed] of Object.entries(inputs))
    if (observe(file, observed.startsWith("sha256:")) !== observed) return true;
  return false;
}

function observe(file: string, read: boolean): string {
  try {
    if (read)
      return (
        "sha256:" +
        crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
      );
    const stat = fs.statSync(file);
    return stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "unavailable";
  }
}
