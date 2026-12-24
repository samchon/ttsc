import fs from "node:fs";
import path from "node:path";

/**
 * The cache-key snapshots `@ttsc/metro` keeps for a project, which `ttsc clean`
 * removes.
 *
 * They are Metro's side of a cache whose results live elsewhere. Removing them
 * is safe because the static key of every stored result names the random epoch
 * of the snapshot it was made under. A new snapshot has another epoch, so the
 * next Metro start transforms every module once and reaches no older result.
 *
 * Earlier versions kept the snapshots in `node_modules/.cache/ttsc-metro` and
 * their recovery documents beside that directory. Both are listed.
 *
 * @param projectRoot Root of the project to clean, which is Metro's
 *   `projectRoot`.
 * @evidence contracts/common.md#principled-implementation The epoch in the static key makes every older result unreachable, so removal can cost work and never serve a stale answer.
 * @evidence contracts/common.md#clear-and-simple-design One list serves the command and the API; deletion safety stays with the cleanup transaction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only names the Metro adapter itself writes are listed; the shared cache directory is never a target.
 * @evidence contracts/common.md#meaningful-documentation The prose states why removal is safe and which places earlier versions used.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins and one listing name the entries, and an absent or unreadable directory holds none to remove.
 * @evidence contracts/performance.md#efficient-algorithms One listing of the project's shared cache directory, which has one entry per tool.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A clean asks once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The list is the caller's and no handle is held.
 */
export function metroSnapshotTargets(projectRoot: string): string[] {
  const shared = path.join(projectRoot, "node_modules", ".cache");
  return [
    path.join(shared, "ttsc", "metro"),
    ...entries(shared)
      .filter(
        (name) =>
          name === "ttsc-metro" || name.startsWith("ttsc-metro.unhealthy-"),
      )
      .map((name) => path.join(shared, name)),
  ];
}

function entries(directory: string): string[] {
  try {
    return fs.readdirSync(directory);
  } catch {
    return [];
  }
}
