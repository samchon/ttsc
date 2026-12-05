import type { ITtscProjectInputSnapshot } from "../../../structures/internal/ITtscProjectInputSnapshot";

/**
 * Add the paths workspace ownership consulted to a project-input snapshot, so
 * the watch observes them as exact files beside the project rules' inputs.
 *
 * Paths join both the normalized and the declared lists, since the watcher
 * registers declared spellings when a snapshot carries them. A path already
 * present is not repeated.
 *
 * @evidence contracts/common.md#principled-implementation Ownership inputs are exact paths, possibly missing, which is the snapshot's own exact-file channel; they never become reload inputs because ownership is decided afresh per check.
 * @evidence contracts/common.md#clear-and-simple-design One pure merge serves the cycle-start replay and the post-check publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The original snapshot is not mutated and keeps its root, globs and reload lists.
 * @evidence contracts/common.md#meaningful-documentation The comment states which lists receive the paths and why declared spellings are included.
 * @evidence contracts/portability.md#os-neutral-implementation Paths keep the native absolute spelling the host reported; identity resolution stays with the watcher.
 * @evidence contracts/performance.md#efficient-algorithms One set per list deduplicates in time linear in the paths.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A merge is cheap and always reflects the latest inputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The result holds new arrays of the given paths and retains no handle.
 */
export function withWorkspaceInputFiles(
  snapshot: ITtscProjectInputSnapshot,
  files: readonly string[],
): ITtscProjectInputSnapshot {
  if (files.length === 0) return snapshot;
  const merge = (current: readonly string[]): string[] => [
    ...new Set([...current, ...files]),
  ];
  return {
    ...snapshot,
    files: merge(snapshot.files),
    ...(snapshot.declared === undefined
      ? {}
      : {
          declared: {
            ...snapshot.declared,
            files: merge(snapshot.declared.files),
          },
        }),
  };
}
