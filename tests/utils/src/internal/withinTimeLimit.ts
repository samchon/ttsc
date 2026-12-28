import vm from "node:vm";

/**
 * Run one synchronous task and interrupt it when it does not end.
 *
 * A task whose cost grows with the square of a long input would otherwise hold
 * its unit worker until the deadline of the whole run. The limit judges no
 * speed. A linear reading of the same input takes a small part of a second.
 *
 * @evidence contracts/common.md#principled-implementation The engine itself interrupts a task that never yields, which no timer of the same thread can do.
 * @evidence contracts/common.md#clear-and-simple-design One call returns the value of the task or throws what it threw.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The limit is fixed and wide, so it cannot be tuned to let a slow reading pass.
 * @evidence contracts/common.md#meaningful-documentation The comment says why the limit exists and what it does not judge.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The engine interrupts the same way on every system.
 * @evidence contracts/performance.md#efficient-algorithms One context and one call; the task dominates.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call runs its own task.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The context is dropped with the call.
 */
export function withinTimeLimit<T>(task: () => T): T {
  return vm.runInNewContext("task()", { task }, { timeout: 30_000 }) as T;
}
