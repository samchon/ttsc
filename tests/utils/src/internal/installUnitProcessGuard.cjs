"use strict";
/**
 * Refuses every process start in this thread. `UnitWorkerPool` preloads it with
 * `--require`, which also runs in every worker thread; `--import` does not reach
 * a thread that evaluates its source. A thread with flags of its own inherits
 * none, so it gets the preload added. Node itself strips the types below, because
 * the loaders are not registered yet.
 *
 * @evidence contracts/common.md#principled-implementation One guard covers the thread's only node:child_process, for ESM and CommonJS importers alike.
 * @evidence contracts/common.md#clear-and-simple-design The module installs the guard as it loads and exports the one function its worker needs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The installation is proven by a start through the module object, so an unguarded worker runs no case.
 * @evidence contracts/common.md#meaningful-documentation The comment states who loads it, why as a CommonJS preload and what a thread gets.
 * @evidence contracts/portability.md#os-neutral-implementation It depends on Node's module system alone.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The module chooses no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The guard is installed once per thread.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The guard lasts as long as its thread and holds the refusals of one case.
 */
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const workerThreads = require("node:worker_threads");

const { answerDirectoryCaseQuery } = require("./answerDirectoryCaseQuery.ts");
const { guardUnitProcesses } = require("./guardUnitProcesses.ts");

const enterCase = guardUnitProcesses(childProcess, answerDirectoryCaseQuery);
const { Worker } = workerThreads;
workerThreads.Worker = class extends Worker {
  constructor(file, options) {
    super(
      file,
      options?.execArgv
        ? {
            ...options,
            execArgv: ["--require", __filename, ...options.execArgv],
          }
        : options,
    );
  }
};
syncBuiltinESMExports();

const refusals = enterCase("the runner");
try {
  childProcess.spawnSync("ttsc-unit-guard");
} catch {
  // Expected; an unguarded start would only miss the program.
}
if (!refusals().length) throw new Error("The unit process guard is not active");

module.exports = { enterCase };
