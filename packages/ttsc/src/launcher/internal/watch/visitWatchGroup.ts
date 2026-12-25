/**
 * Finish a group of independent watch operations before throwing (#3141). A
 * single failure keeps its identity. Several keep their order.
 *
 * @param group The subscriptions or listeners to visit.
 * @param visit The operation on each member.
 * @param first An optional release that must precede all notifications.
 * @evidence contracts/common.md#principled-implementation A failed release cannot prevent notification of an independent owner.
 * @evidence contracts/common.md#clear-and-simple-design One pass collects the failures in execution order.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller receives every thrown value after all attempts.
 * @evidence contracts/common.md#meaningful-documentation The summary states the failure guarantees and the parameters specify the order.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation delegates native work to the supplied callbacks.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the supplied iterable stores only failures.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each callback belongs to this notification or release.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only thrown values survive the visit. The caller owns watch registration and detachment.
 */
export function visitWatchGroup<T>(
  group: Iterable<T>,
  visit: (member: T) => void,
  first?: () => void,
): void {
  let errors: unknown[] | undefined;
  try {
    first?.();
  } catch (error) {
    errors = [error];
  }
  for (const member of group)
    try {
      visit(member);
    } catch (error) {
      (errors ??= []).push(error);
    }
  if (errors === undefined) return;
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(errors, "ttsc: watch group failed");
}
