/**
 * Whether a membership read started strictly after every event in a batch.
 * Events and reads can share a clock tick and the clock can move backwards.
 *
 * @param since Earliest read among all projects, if each start is known.
 * @param events The directory events whose membership is in question.
 * @returns True when the report answers the whole batch.
 *
 * @evidence contracts/common.md#principled-implementation A same-tick read cannot establish that it saw the event.
 * @evidence contracts/common.md#clear-and-simple-design One comparison rule applies to all projects and event kinds.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Event order is not assumed to be timestamp order.
 * @evidence contracts/common.md#meaningful-documentation The time boundary and the meaning of an unknown start are explicit.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The comparison uses numeric timestamps.
 * @evidence contracts/performance.md#efficient-algorithms The batch needs one traversal at most.
 * @evidence contracts/performance.md#reuse-equivalent-work Only a superseded listing needs the comparison.
 * @evidence contracts/performance.md#bound-retention-and-release-resources No events survive the call.
 */
export function watchMembershipReadCovers(
  since: number | undefined,
  events: readonly { at: number }[],
): boolean {
  return since !== undefined && since > Math.max(...events.map(({ at }) => at));
}
