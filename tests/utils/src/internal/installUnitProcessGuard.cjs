"use strict";
/**
 * Refuses every process start, every connection, datagram and name lookup off
 * this machine, every write into the checkout, the user's home or a shared
 * temporary folder, every wait for time to pass, every replacement of a timer,
 * the clock, the runtime's identity or a standard stream in this thread, and in
 * the worker's own thread every count of calls. `fetch` is not among them,
 * because `bootTtsc` runs on the globals of a web worker, which its cases have
 * to supply; the connection guard covers the real one. A listener does its
 * deeds in the name of the case that added it.
 *
 * `UnitWorkerPool` preloads the module with `--require`, which also runs in
 * every worker thread; `--import` does not reach a thread that evaluates its
 * source. A thread with flags of its own inherits none, so it gets the preload
 * added. A thread gets the folders its process computed, because a case may
 * have changed the environment by then. Node itself strips the types below,
 * because the loaders are not registered yet.
 *
 * A deed of no known case goes to the pool over the worker's pipe, whose
 * descriptor every thread of the process shares. A thread names no case, since
 * several can use one thread. A write waits while the worker reads the pipe on
 * Windows, which is short: the pool answers each report of a file at once.
 *
 * A helper that replaces a part of the product for its case hands the way back
 * to `undoAfterCase`, and the next case finds the product as it is.
 *
 * @evidence contracts/common.md#principled-implementation One guard covers the thread's only node:child_process, node:net, node:dgram, node:dns and node:fs, and the prototypes of every emitter, for ESM and CommonJS importers alike, and its shared globals.
 * @evidence contracts/common.md#clear-and-simple-design The module installs the guards as it loads and owns the pipe's descriptor. Its worker opens cases with enterCase, ends the last with forgetTimers, reports with write and limits its own end with startTimer. A case ends a period with expireTimer and every one with expireAllTimers, through the helpers of those names, a helper has its change undone with undoAfterCase, and the unit loader's own guard refuses with refuse.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each installation is proven by an attempt through the module object, so an unguarded worker runs no case. A refusal in any thread, and before the first case, reaches the pool.
 * @evidence contracts/common.md#meaningful-documentation The comment states who loads it, why as a CommonJS preload, what a thread gets and how a deed without a case is told.
 * @evidence contracts/portability.md#os-neutral-implementation It depends on Node's module system alone; guardUnitWrites adds the physical name of each folder it is given.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The module chooses no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The guard is installed once per thread, and threads reuse the folders of their process.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The guard lasts as long as its thread; createUnitRefusals bounds the records, and each entered case empties the list of undoings.
 */
const { AsyncLocalStorage } = require("node:async_hooks");
const childProcess = require("node:child_process");
const dgram = require("node:dgram");
const dns = require("node:dns");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const inspector = require("node:inspector");
const { syncBuiltinESMExports } = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const timers = require("node:timers");
const workerThreads = require("node:worker_threads");

const { answerDirectoryCaseQuery } = require("./answerDirectoryCaseQuery.ts");
const { createUnitRefusals } = require("./createUnitRefusals.ts");
const { guardUnitConnections } = require("./guardUnitConnections.ts");
const { guardUnitGlobals } = require("./guardUnitGlobals.ts");
const { guardUnitListeners } = require("./guardUnitListeners.ts");
const { guardUnitProcesses } = require("./guardUnitProcesses.ts");
const { guardUnitProfiles } = require("./guardUnitProfiles.ts");
const { guardUnitTime } = require("./guardUnitTime.ts");
const { guardUnitWrites } = require("./guardUnitWrites.ts");
const { writeUnitReport } = require("./writeUnitReport.ts");

// Cases may replace functions of the builtin modules. The protocol keeps its
// own, and the worker a timer that ends.
const { writeSync } = fs;
const { setTimeout: startTimer } = timers;
// The pool's pipe. The guard's own case gives the threads it starts a file.
const channel = workerThreads.getEnvironmentData("ttsc-unit-channel") ?? 3;
const write = (bytes) => writeSync(channel, bytes);

const PLACES = "ttsc-unit-places";
const checkout = path.resolve(__dirname, "../../../..");

function places() {
  const { TTSC_TEST_RUN_ROOT, TTSC_UNIT_TRACE } = process.env;
  const temporary = [os.tmpdir(), TTSC_TEST_RUN_ROOT].filter(Boolean);
  // The temporary folders other processes share: the run root's own, and on
  // POSIX /tmp, which ttsc tries when the first is unusable and macOS keeps
  // apart from it. A file left there outlives the run.
  const shared = TTSC_TEST_RUN_ROOT ? [path.dirname(TTSC_TEST_RUN_ROOT)] : [];
  if (process.platform !== "win32") shared.push("/tmp");
  // A worker's USERPROFILE is its temporary folder; the account names the home.
  const home =
    process.platform === "win32" ? os.userInfo().homedir : os.homedir();
  const found = {
    guarded: [checkout, home, ...shared],
    open: [
      ...temporary,
      // The loaders' store of compiled sources, and the runner's own receipts.
      path.join(checkout, "node_modules", ".cache", "ttsc-test-modules"),
      ...(TTSC_UNIT_TRACE ? [TTSC_UNIT_TRACE] : []),
    ],
    // The path of a Unix socket has a short limit, which macOS's temporary
    // folder exceeds, so the transform pool places its socket below /tmp.
    prefixes: shared.map((folder) => path.join(folder, "ttsc-pool-")),
  };
  workerThreads.setEnvironmentData(PLACES, found);
  return found;
}

const { bind, enter, refuse } = createUnitRefusals((deed, stack) =>
  writeUnitReport(write, { type: "refused", deed, stack }),
);
guardUnitListeners({ EventEmitter, EventTarget }, bind);
guardUnitProcesses(childProcess, process, answerDirectoryCaseQuery, refuse);
// A case that counts calls has a thread of its own.
if (workerThreads.isMainThread) guardUnitProfiles(inspector, refuse);
guardUnitConnections({ dgram, dns, net }, refuse);
guardUnitWrites(
  fs,
  workerThreads.getEnvironmentData(PLACES) ?? places(),
  refuse,
);
const {
  expire: expireTimer,
  expireAll: expireAllTimers,
  forget: forgetTimers,
} = guardUnitTime(
  {
    timers: globalThis,
    promises: timers.promises,
    atomics: Atomics,
    signals: AbortSignal,
    mainThread: workerThreads.isMainThread,
  },
  refuse,
);
Object.assign(timers, {
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
});
guardUnitGlobals(
  [
    [
      "globalThis",
      globalThis,
      ["Timeout", "Interval", "Immediate"].flatMap((name) => [
        `set${name}`,
        `clear${name}`,
      ]),
    ],
    ["AbortSignal", AbortSignal, ["timeout"]],
    [
      "Atomics",
      Atomics,
      [
        "wait",
        ...(typeof Atomics.waitAsync === "function" ? ["waitAsync"] : []),
      ],
    ],
    ["Date", Date, ["now"]],
    ["process", process, ["arch", "execPath", "platform"]],
    ["process.stdout", process.stdout, ["write"]],
    ["process.stderr", process.stderr, ["write"]],
  ],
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

// In a context of its own, so that nothing started later belongs to this check.
AsyncLocalStorage.snapshot()(() => {
  const refusals = enter("the runner");
  const attempts = [
    () => childProcess.spawnSync("ttsc-unit-guard"),
    () => new net.Socket().connect(1, "ttsc-unit-guard.invalid"),
    () => dgram.Socket.prototype.send("", 1, "ttsc-unit-guard.invalid"),
    () => dns.lookup("ttsc-unit-guard.invalid", () => {}),
    () => fs.unlinkSync(path.join(checkout, "ttsc-unit-guard")),
    () => (Date.now = Date.now),
    () => timers.promises.setInterval(2),
  ];
  // Node itself refuses a call without a program, so this replaces no process.
  if (process.execve !== undefined) attempts.push(() => process.execve());
  if (workerThreads.isMainThread)
    attempts.push(() =>
      new inspector.Session().post("Profiler.startPreciseCoverage"),
    );
  for (const attempt of attempts)
    try {
      attempt();
    } catch {
      // Expected; an unguarded attempt would only miss its target.
    }
  if (refusals().length !== attempts.length)
    throw new Error("The unit guard is not active");
});

const undoings = [];
const undoAfterCase = (undo) => void undoings.push(undo);
const enterCase = (name, onRefused) => {
  forgetTimers();
  for (const undo of undoings.splice(0)) undo();
  return enter(name, onRefused);
};
module.exports = {
  enterCase,
  expireAllTimers,
  expireTimer,
  forgetTimers,
  refuse,
  startTimer,
  undoAfterCase,
  write,
};
