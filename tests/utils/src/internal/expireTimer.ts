import { createRequire } from "node:module";

/**
 * End the oldest timer of this thread that was started with exactly this
 * period, and wait until there is one.
 *
 * No period of more than a millisecond ends by itself in a unit case
 * (`guardUnitTime`). The case ends the one it tests, so neither the machine's
 * speed nor another timer decides what happens first. An interval goes on and
 * can be ended again.
 *
 * @param milliseconds The period the timer was started with.
 * @evidence contracts/common.md#principled-implementation The timer that the code under test started runs its own task; nothing else is simulated.
 * @evidence contracts/common.md#clear-and-simple-design The guard that holds the timers ends them, and this function is the way of a case to it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The case replaces no global timer, and a period that never begins is refused by name.
 * @evidence contracts/common.md#meaningful-documentation States why a case has to end a period and which timer is chosen.
 * @evidence contracts/portability.md#os-neutral-implementation The call asks the system nothing.
 * @evidence contracts/performance.md#efficient-algorithms The wait is one turn of the event loop for each look.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call ends one period.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The guard owns the timers.
 */
export function expireTimer(milliseconds: number): Promise<void> {
  // The pool preloaded this very module.
  const guard = createRequire(import.meta.url)(
    "./installUnitProcessGuard.cjs",
  ) as { expireTimer(milliseconds: number): Promise<void> };
  return guard.expireTimer(milliseconds);
}
