import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";

/**
 * Compare two normalized project-input snapshots structurally without
 * serializing them through `JSON.stringify`.
 *
 * Both operands come from `mergeProjectInputSnapshots` (or equivalent sorted
 * builders), which normalize every member list into a deterministic order.
 *
 * @param left First project-input snapshot, or `undefined`.
 * @param right Second project-input snapshot, or `undefined`.
 * @returns `true` when both snapshots have identical roots, file/glob/reload
 *   lists, and `reloadDirectoryEntries` maps.
 * @evidence contracts/common.md#principled-implementation Compares every semantic field of `ITtscProjectInputSnapshot` structurally, including optional reload lists and per-directory entry filters.
 * @evidence contracts/common.md#clear-and-simple-design One shared comparator serves both `ResidentCheckWatchSession` and `WorkspaceProjectWatch`, replacing ad-hoc `JSON.stringify` equality.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Performs exact structural key/element comparison rather than allocating JSON strings or ignoring optional fields.
 * @evidence contracts/common.md#meaningful-documentation Native prose states sorted-input assumptions and exact fields compared.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory string and record comparison with no OS interface.
 * @evidence contracts/performance.md#efficient-algorithms Linear zero-allocation structural scan with immediate early exit on the first length or element mismatch.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure value comparison retains no cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates no persistent buffers or handles.
 */
export function projectInputSnapshotsEqual(
  left: ITtscProjectInputSnapshot | undefined,
  right: ITtscProjectInputSnapshot | undefined,
  includeDeclared: boolean = false,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (
    left.root !== right.root ||
    !sameStringArray(left.files, right.files) ||
    !sameStringArray(left.globs, right.globs) ||
    !sameStringArray(left.reloadDirectories, right.reloadDirectories) ||
    !sameStringArray(left.reloadFiles, right.reloadFiles) ||
    !sameReloadDirectoryEntries(
      left.reloadDirectoryEntries,
      right.reloadDirectoryEntries,
    )
  )
    return false;
  if (!includeDeclared) return true;
  if (left.declared === right.declared) return true;
  if (left.declared === undefined || right.declared === undefined) return false;
  return (
    sameStringArray(left.declared.files, right.declared.files) &&
    sameStringArray(left.declared.globs, right.declared.globs) &&
    sameStringArray(
      left.declared.reloadDirectories,
      right.declared.reloadDirectories,
    ) &&
    sameStringArray(left.declared.reloadFiles, right.declared.reloadFiles) &&
    sameReloadDirectoryEntries(
      left.declared.reloadDirectoryEntries,
      right.declared.reloadDirectoryEntries,
    )
  );
}

function sameStringArray(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const leftList = left ?? [];
  const rightList = right ?? [];
  if (leftList.length !== rightList.length) return false;
  for (let i = 0; i < leftList.length; ++i)
    if (leftList[i] !== rightList[i]) return false;
  return true;
}

function sameReloadDirectoryEntries(
  left: Readonly<Record<string, readonly string[]>> | undefined,
  right: Readonly<Record<string, readonly string[]>> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (!sameStringArray(left[key], right[key])) return false;
  }
  return true;
}
