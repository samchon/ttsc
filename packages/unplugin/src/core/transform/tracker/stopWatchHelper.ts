import type { ChildProcess } from "node:child_process";

/**
 * Ask a watch helper to end, if it ever started.
 *
 * `spawn` answers a refusal of the system with a child that has no process id.
 * Its handle holds the unset id 0, and a signal to that id reaches the process
 * group of the caller (samchon/ttsc#3626).
 *
 * @evidence contracts/common.md#principled-implementation Node sets the process id only of a child that started, so its absence is the refusal.
 * @evidence contracts/common.md#clear-and-simple-design One guard serves every place that ends a helper.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed signal reaches the caller, and no end is claimed.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a refused child lacks and what a signal to it does.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports a refusal alike on every system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One field is read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signal is an effect.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function stopWatchHelper(child: ChildProcess): void {
  if (child.pid !== undefined) child.kill();
}
