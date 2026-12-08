/**
 * What the watch launcher does in response to one directory event over the
 * compiler's inputs, as planned by {@link planCompilerDirectoryWatchEvent}.
 *
 * @evidence contracts/common.md#principled-implementation Changes, inode rearming and population refresh are separate decisions rather than treating every backend event as a content edit.
 * @evidence contracts/common.md#clear-and-simple-design Four fields carry the planner's independent actions to the topology owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The plan represents actual supported watcher actions without consumer or fixture identities.
 * @evidence contracts/common.md#meaningful-documentation Member paragraphs explain tracked changes, Windows rearm absence and unnamed-event refresh following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation The rearm field exposes the native backend distinction explicitly; the type performs no guessed filesystem case conversion.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export type CompilerDirectoryWatchEventPlan = {
  /** Tracked input candidates for the caller to check before reporting changes. */
  changes: string[];

  /**
   * Directories that appeared without anything the compiler reads. A backend
   * that watches single directories watches them with the last listing, and
   * looks at them once more after it does.
   */
  observe?: string[];

  /**
   * Tracked files selected for per-file watcher rearming after a rename or an
   * unnamed event. This plan alone does not establish inode replacement. Always
   * empty on Windows, where inputs are observed through their directories
   * only.
   */
  rearm: string[];

  /**
   * Recompute the watch topology, because the event may have added or removed
   * an input (an unnamed event, or a name that is not a tracked file).
   */
  refresh: boolean;

  /**
   * The event's kind showed it cannot move membership, although its name alone
   * would have listed (samchon/ttsc#2015). That judgment assumes the current
   * membership is complete; a build that throws before reporting its own leaves
   * that unproven, so the caller lists once then (samchon/ttsc#2016).
   */
  skippedByKind?: true;
};
