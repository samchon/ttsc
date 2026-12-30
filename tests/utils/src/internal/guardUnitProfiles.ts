import type inspector from "node:inspector";

/**
 * Refuse to count calls in a thread that runs more than one case.
 *
 * V8 has one set of counts per isolate. A case that starts a count takes the
 * counts of the unit coverage away, and one that stops it ends them for every
 * later case. It also reads functions that an earlier case left compiled
 * without counts. `runCoverageCase` gives such a case an isolate of its own.
 *
 * @param target Module object whose sessions are guarded. The promises form of
 *   the module takes the method over as it loads, so guard before that.
 * @param refuse Tells the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation Every coverage-altering command of the inspector protocol passes through this method, so no case can start, take, stop or disable precise coverage unseen.
 * @evidence contracts/common.md#clear-and-simple-design One wrapper checks one set of refused profiler commands; which threads get it belongs to installUnitProcessGuard.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every refused command never reaches V8, and every other command passes unchanged.
 * @evidence contracts/common.md#meaningful-documentation States what a count in a shared thread breaks, what a case does instead and when to install the guard.
 * @evidence contracts/portability.md#os-neutral-implementation The inspector protocol is the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each command costs one set lookup by its name.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every command is judged by its name alone; no answer is shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The replacement holds only the fixed four-name refusal set.
 */
export function guardUnitProfiles(
  target: Pick<typeof inspector, "Session">,
  refuse: (deed: string) => never,
): void {
  const { prototype } = target.Session;
  const { post } = prototype;
  prototype.post = function (
    this: inspector.Session,
    ...command: unknown[]
  ): void {
    if (typeof command[0] === "string" && REFUSED_COMMANDS.has(command[0]))
      refuse("count calls outside runCoverageCase");
    Reflect.apply(post, this, command);
  };
}

const REFUSED_COMMANDS = new Set([
  "Profiler.startPreciseCoverage",
  "Profiler.stopPreciseCoverage",
  "Profiler.takePreciseCoverage",
  "Profiler.disable",
]);
