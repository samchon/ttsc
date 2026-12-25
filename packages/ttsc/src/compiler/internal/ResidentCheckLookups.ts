/**
 * Where the compiler looks for what a resident host's Program could not
 * resolve, as `tsc --traceResolution` would tell it from a Program of its own.
 *
 * @evidence contracts/common.md#principled-implementation The host asks the compiler's own resolver again for the imports its Program holds no file for.
 * @evidence contracts/common.md#clear-and-simple-design Two lists carry what the watch reads: the trace, and the files found by now.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The type executes nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose names the command the answer stands for and each member its content.
 * @evidence contracts/portability.md#os-neutral-implementation Paths keep the compiler's spelling, and the reader makes them native.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type owns no resource.
 */
export type ResidentCheckLookups = {
  /**
   * Absolute paths outside the Program that show an import to resolve otherwise
   * by now: the file it resolves to, or the one it ended at that is gone.
   */
  files: string[];

  /**
   * The English lines `--traceResolution` prints for these imports, and the
   * errors about references that name no file.
   */
  lines: string[];
};
