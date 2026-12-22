"use strict";
/**
 * Refuses every process start, every connection off this machine and every
 * write into the checkout, the user's home or the shared temporary folder in
 * this thread. `UnitWorkerPool` preloads it with `--require`, which also runs
 * in every worker thread; `--import` does not reach a thread that evaluates its
 * source. A thread with flags of its own inherits none, so it gets the preload
 * added. A thread gets the folders its process computed, because a case may
 * have changed the environment by then. Node itself strips the types below,
 * because the loaders are not registered yet.
 *
 * @evidence contracts/common.md#principled-implementation One guard covers the thread's only node:child_process, node:net and node:fs, for ESM and CommonJS importers alike.
 * @evidence contracts/common.md#clear-and-simple-design The module installs the guards as it loads. Its worker opens cases with enterCase, and the unit loader's own guard refuses with refuse.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each installation is proven by an attempt through the module object, so an unguarded worker runs no case.
 * @evidence contracts/common.md#meaningful-documentation The comment states who loads it, why as a CommonJS preload and what a thread gets.
 * @evidence contracts/portability.md#os-neutral-implementation It depends on Node's module system alone; the temporary folders are named by both their given and their physical spelling, which differ on Windows and macOS.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The module chooses no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The guard is installed once per thread, and threads reuse the folders of their process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The guard lasts as long as its thread and holds the refusals of one case.
 */
const childProcess = require("node:child_process");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const workerThreads = require("node:worker_threads");

const { answerDirectoryCaseQuery } = require("./answerDirectoryCaseQuery.ts");
const { createUnitRefusals } = require("./createUnitRefusals.ts");
const { guardUnitConnections } = require("./guardUnitConnections.ts");
const { guardUnitProcesses } = require("./guardUnitProcesses.ts");
const { guardUnitWrites } = require("./guardUnitWrites.ts");

const PLACES = "ttsc-unit-places";
const checkout = path.resolve(__dirname, "../../../..");

function places() {
  const { TTSC_TEST_RUN_ROOT, TTSC_UNIT_TRACE } = process.env;
  const temporary = [os.tmpdir(), TTSC_TEST_RUN_ROOT].filter(Boolean);
  // The run root lies in the temporary folder all processes of the user share.
  // A file left there outlives the run, and on POSIX no other folder covers it.
  const shared = TTSC_TEST_RUN_ROOT ? [path.dirname(TTSC_TEST_RUN_ROOT)] : [];
  const spell = (folders) => [
    ...folders,
    ...folders.map((folder) => fs.realpathSync.native(folder)),
  ];
  const found = {
    guarded: [checkout, os.homedir(), ...spell(shared)],
    open: [
      ...spell(temporary),
      // The loaders' store of compiled sources, and the runner's own receipts.
      path.join(checkout, "node_modules", ".cache", "ttsc-test-modules"),
      ...(TTSC_UNIT_TRACE ? [TTSC_UNIT_TRACE] : []),
    ],
  };
  workerThreads.setEnvironmentData(PLACES, found);
  return found;
}

const { enter, refuse } = createUnitRefusals();
guardUnitProcesses(childProcess, answerDirectoryCaseQuery, refuse);
guardUnitConnections(net, refuse);
guardUnitWrites(
  fs,
  workerThreads.getEnvironmentData(PLACES) ?? places(),
  refuse,
);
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

const refusals = enter("the runner");
for (const attempt of [
  () => childProcess.spawnSync("ttsc-unit-guard"),
  () => new net.Socket().connect(1, "ttsc-unit-guard.invalid"),
  () => fs.unlinkSync(path.join(checkout, "ttsc-unit-guard")),
])
  try {
    attempt();
  } catch {
    // Expected; an unguarded attempt would only miss its target.
  }
if (refusals().length !== 3) throw new Error("The unit guard is not active");

module.exports = { enterCase: enter, refuse };
