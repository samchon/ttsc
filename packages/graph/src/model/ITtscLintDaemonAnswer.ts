/**
 * One verb's answer from a resident lint sidecar.
 *
 * @evidence contracts/common.md#principled-implementation The verb's own JSON stays apart from what the resident envelope says about it.
 * @evidence contracts/common.md#clear-and-simple-design Two members carry the result and the one fact that qualifies its lifetime.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A sidecar that states nothing about its sources leaves the member absent; no empty list is invented for it.
 * @evidence contracts/common.md#meaningful-documentation Native member prose separates an absent list from an empty one and from the null of a complete set.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only: it contains no loop or algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only: it computes nothing another request could share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only: it holds no handle, task or retained state.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation data shape only: it touches no file, path or process.
 */
export interface ITtscLintDaemonAnswer {
  /** The verb's result, as the JSON text the direct command would print. */
  result: string;

  /**
   * Globs of the sources whose change can add to a `graph-nodes` result.
   *
   * Empty when any source can, and null when the set is complete. Absent from a
   * sidecar too old to say.
   */
  pendingSources?: readonly string[] | null;
}
