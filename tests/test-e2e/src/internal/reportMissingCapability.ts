/**
 * Say that this host cannot run some rows of a case that otherwise goes on.
 *
 * A row that ends without a word looks like one that passed. The line goes to
 * standard error, because the standard output of a worker can be its answer.
 *
 * @param rows What was left out, in words joined by hyphens.
 * @evidence contracts/common.md#principled-implementation The caller has seen the host refuse the operation that its rows need, and names those rows.
 * @evidence contracts/common.md#clear-and-simple-design One line has the form that the runtime corpus prints for its physical dependency roots.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The helper decides no skip and hides no failure. A case that can run nothing returns false instead.
 * @evidence contracts/common.md#meaningful-documentation The comment states why the line exists and which stream carries it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The helper prints a fixed line and asks the system nothing.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One line is written per omission.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No answer is computed that a later call could take.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept after the write.
 */
export function reportMissingCapability(rows: string): void {
  console.error(`CAPABILITY-SKIPPED:${rows}`);
}
