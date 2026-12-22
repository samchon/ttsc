/**
 * What the watch launcher does in response to one directory event over the
 * compiler's inputs, as planned by {@link planCompilerDirectoryWatchEvent}.
 *
 * @evidence contracts/common.md#principled-implementation Changes, newly watched directories and population refresh are separate decisions rather than treating every backend event as a content edit.
 * @evidence contracts/common.md#clear-and-simple-design Three fields carry the planner's independent actions to the topology owner, which knows the watchers and renews them itself.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The plan represents actual supported watcher actions without consumer or fixture identities.
 * @evidence contracts/common.md#meaningful-documentation Member paragraphs explain tracked changes, observed directories and unnamed-event refresh following the documentation skill.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds paths as the event spelled them and names no platform.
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
   * Recompute the watch topology, because the event may have added or removed
   * an input (an unnamed event, or a name that is not a tracked file).
   */
  refresh: boolean;
};
