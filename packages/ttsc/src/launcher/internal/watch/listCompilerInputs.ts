import { runCompilerListing } from "./runCompilerListing";

/**
 * Ask the native compiler which files one project's Program holds.
 *
 * The compiler loads the whole Program to answer, so a watch asks only where no
 * build's report and no resident host can. The call blocks its thread until the
 * compiler exits; `listCompilerInputsInWorker` runs it on a thread of its own.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's own `--listFilesOnly` report is the authority for membership, and a failed report without any file throws.
 * @evidence contracts/common.md#clear-and-simple-design One native invocation serves the synchronous and the background listing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Predicted outputs are never subtracted from the compiler's answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cost of one call and which thread it occupies.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation runCompilerListing owns the native process and its paths.
 * @evidence contracts/performance.md#efficient-algorithms One compiler process per call, then one pass over its lines.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier listing still stands.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The captured output is dropped once its paths are returned.
 */
export function listCompilerInputs(
  ...[project, options]: Parameters<typeof runCompilerListing>
): string[] {
  return runCompilerListing(project, options).files;
}
