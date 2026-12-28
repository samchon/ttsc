/**
 * Do something to every member of a group, and throw only then what failed
 * (#3141). A handle that cannot be closed thus leaves no other one open.
 *
 * A single failure is thrown as it is. Several become one `AggregateError` with
 * all of them in order, whose message repeats theirs.
 *
 * @param group The members to visit. One that is added meanwhile counts if the
 *   iterable yields it.
 * @param attempt What is done to each.
 * @param first What has to be done before, and can fail like a member.
 * @evidence contracts/common.md#principled-implementation Every member has its turn, whatever the others did, and no failure is lost.
 * @evidence contracts/common.md#clear-and-simple-design One pass collects the failures. What a member is stays with the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The caller receives every thrown value after the last attempt.
 * @evidence contracts/common.md#meaningful-documentation The prose states when and what is thrown, and the parameters state the order.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The supplied callbacks own any native work.
 * @evidence contracts/performance.md#efficient-algorithms One pass, which stores nothing but failures.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each attempt is an effect.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the thrown error outlives the call.
 */
export function attemptEach<T>(
  group: Iterable<T>,
  attempt: (member: T) => void,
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
      attempt(member);
    } catch (error) {
      (errors ??= []).push(error);
    }
  if (errors === undefined) return;
  if (errors.length === 1) throw errors[0];
  throw new AggregateError(
    errors,
    `ttsc: ${errors.length} failures: ${errors
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join("; ")}`,
  );
}
