import { joinWorkspaceInput } from "./joinWorkspaceInput";
import { workspaceInputsChanged } from "./workspaceInputsChanged";

/**
 * Publish the paths workspace ownership consulted in one check to the watch,
 * and request another cycle when a newly watched path had already moved.
 *
 * A path the watch did not observe while the check read it may change before
 * its watcher registers, and no event reports that change. Once publication
 * returns, each newly added path is observed again and compared with what the
 * check recorded. Paths watched before the check report their own changes.
 *
 * @param watched The sorted paths the watch already observes.
 * @param consulted What each reader of this check's workspace consulted.
 *   Readers that disagree about an added path leave it as moved
 *   (`joinWorkspaceInput`).
 * @param publish Registers the given sorted paths with the watch.
 * @param onStale Requests another cycle.
 * @returns The sorted paths the watch now observes.
 * @evidence contracts/common.md#principled-implementation Registration completes before the comparison, so an edit is either reported by the new watcher or found by the comparison.
 * @evidence contracts/common.md#clear-and-simple-design The caller supplies how paths are published and how a cycle is requested; this step owns only the order and the choice of paths.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A publication that fails propagates without a comparison or a cycle request, and an unchanged path set publishes nothing.
 * @evidence contracts/common.md#meaningful-documentation The comment states why only added paths are compared and why the comparison follows registration.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through as the host reported them; the comparison owns filesystem access.
 * @evidence contracts/performance.md#efficient-algorithms One set lookup per consulted path selects the added paths, and only those are joined and observed again.
 * @evidence contracts/performance.md#reuse-equivalent-work An unchanged path set skips publication and comparison entirely.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The step retains nothing; the caller keeps the returned list.
 */
export async function publishConsultedWorkspaceInputs(
  watched: readonly string[],
  consulted: readonly Readonly<Record<string, string>>[],
  publish: (files: readonly string[]) => Promise<void>,
  onStale: (() => void) | undefined,
): Promise<readonly string[]> {
  const files = [
    ...new Set(consulted.flatMap((record) => Object.keys(record))),
  ].sort();
  if (
    files.length === watched.length &&
    files.every((file, index) => file === watched[index])
  )
    return watched;
  await publish(files);
  const previous = new Set(watched);
  const added: Record<string, string> = {};
  for (const file of files) {
    if (previous.has(file)) continue;
    for (const record of consulted) {
      const observed = record[file];
      if (observed !== undefined) joinWorkspaceInput(added, file, observed);
    }
  }
  if (workspaceInputsChanged(added)) onStale?.();
  return files;
}
