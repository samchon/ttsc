/**
 * Await every promise in a group and throw only after all have settled.
 *
 * This is the asynchronous companion of `attemptEach`: a shutdown or retirement
 * step that rejects never leaves sibling cleanup unjoined. When `message` is
 * given, any rejected `AggregateError` carrying the same message is flattened
 * into the outer error list so repeated retirement chains never nest
 * arbitrarily deep. When `message` is omitted, a single rejection is rethrown
 * directly and multiple rejections become one `AggregateError`.
 *
 * @param work Promises to settle together.
 * @param message Optional summary (or formatter) for the thrown
 *   `AggregateError`.
 * @evidence contracts/common.md#principled-implementation Every promise settles before any rejection propagates, preserving failure order without losing sibling errors or nesting identical retirement chains.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper replaces repeated `Promise.allSettled` rejection collectors across watch and resident process owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No rejection is dropped; single-error passthrough and formatted `AggregateError` semantics remain explicit.
 * @evidence contracts/common.md#meaningful-documentation Prose documents settling order, single-error passthrough and identical-message flattening.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Operates solely on ECMAScript promises and errors.
 * @evidence contracts/performance.md#efficient-algorithms One `Promise.allSettled` pass over `work` allocating error arrays only on failure.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each shutdown or retirement settles distinct effects.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Flattening avoids nested error-chain retention; only the thrown error outlives the call.
 */
export async function settleAll(
  work: Iterable<PromiseLike<unknown>>,
  message?: string | ((errors: readonly unknown[]) => string),
): Promise<void> {
  const results = await Promise.allSettled(work);
  let errors: unknown[] | undefined;
  for (const result of results) {
    if (result.status !== "rejected") continue;
    const reason: unknown = result.reason;
    if (
      typeof message === "string" &&
      reason instanceof AggregateError &&
      reason.message === message
    ) {
      (errors ??= []).push(...reason.errors);
    } else {
      (errors ??= []).push(reason);
    }
  }
  if (errors === undefined) return;
  if (message === undefined) {
    if (errors.length === 1) throw errors[0];
    throw new AggregateError(
      errors,
      `ttsc: ${errors.length} failures: ${errors
        .map((error) =>
          error instanceof Error ? error.message : String(error),
        )
        .join("; ")}`,
    );
  }
  throw new AggregateError(
    errors,
    typeof message === "function" ? message(errors) : message,
  );
}
