/**
 * Refuses every process start in this thread. `UnitWorkerPool` preloads it, and
 * a worker thread inherits its parent's preloads.
 */
import childProcess, { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

import { guardUnitProcesses } from "./guardUnitProcesses";

/**
 * Open a case for the guard of this thread.
 *
 * @evidence contracts/common.md#principled-implementation One guard covers the thread's only node:child_process, for ESM and CommonJS importers alike.
 * @evidence contracts/common.md#clear-and-simple-design The module installs the guard as it loads and exports the one function its worker needs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The installation is proven by a start through a named import, so an unguarded worker runs no case.
 * @evidence contracts/common.md#meaningful-documentation The module comment states who loads it and why a thread is covered.
 * @evidence contracts/portability.md#os-neutral-implementation It depends on Node's module system alone.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The module chooses no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The guard is installed once per thread.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The guard lasts as long as its thread and holds the refusals of one case.
 */
export const enterCase = guardUnitProcesses(childProcess);
syncBuiltinESMExports();

const refusals = enterCase("the runner");
try {
  spawnSync("ttsc-unit-guard");
} catch {
  // Expected; an unguarded start would only miss the program.
}
if (!refusals().length) throw new Error("The unit process guard is not active");
