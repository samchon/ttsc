/**
 * Whether a thrown value carries one of the given error codes.
 *
 * Each caller names the codes that it takes for absence. The search for an
 * upstream transformer accepts more than the readers of files do, because a
 * package that closes the requested path is absent to it as well.
 *
 * @param error The thrown value, which can be anything.
 * @param codes The codes of Node.js that answer yes.
 * @evidence contracts/common.md#principled-implementation Node.js names a failure by the `code` of its error; a value without one matches nothing.
 * @evidence contracts/common.md#clear-and-simple-design One reading of the code, while every caller keeps its own list.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No message text is searched.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the lists differ.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It compares text that Node.js defines for every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One property and a list of at most three codes are read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-time predicate shares no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains no state and acquires no handle.
 */
export function hasErrorCode(
  error: unknown,
  ...codes: readonly string[]
): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && codes.includes(code);
}
