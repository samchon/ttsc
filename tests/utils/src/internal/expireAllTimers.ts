import { createRequire } from "node:module";

/**
 * End every timer of this thread that runs now, once each and the oldest first,
 * as if more time passed than any of them waits for.
 *
 * No period of more than a millisecond ends by itself in a unit case
 * (`guardUnitTime`). A case that tests what a rest of any length leaves alone
 * calls this, and `expireTimer` ends one period that has to be there.
 *
 * @returns The periods that ended, in milliseconds. None says that the code
 *   under test waits for no time at all.
 * @evidence contracts/common.md#principled-implementation The timers that the code under test started run their own tasks; nothing else is simulated.
 * @evidence contracts/common.md#clear-and-simple-design The guard that holds the timers ends them, and this function is the way of a case to it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The case replaces no global timer and guesses no period.
 * @evidence contracts/common.md#meaningful-documentation States which timers end, what the result says and which function ends a known one.
 * @evidence contracts/portability.md#os-neutral-implementation The call asks the system nothing.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the timers of one case.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call ends the periods that run then.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The guard owns the timers.
 */
export function expireAllTimers(): number[] {
  // The pool preloaded this very module.
  const guard = createRequire(import.meta.url)(
    "./installUnitProcessGuard.cjs",
  ) as { expireAllTimers(): number[] };
  return guard.expireAllTimers();
}
