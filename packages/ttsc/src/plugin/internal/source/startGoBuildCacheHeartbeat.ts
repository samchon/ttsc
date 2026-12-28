import {
  type ChildProcess,
  type SpawnOptions,
  spawn,
} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { Worker, type WorkerOptions } from "node:worker_threads";

import { E2ETrace } from "../../../internal/E2ETrace";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { HeldTerminationSignals } from "../../../system/process/HeldTerminationSignals";

/**
 * Refresh the record of one synchronous task independently of the blocked
 * parent thread, from a worker or, where Node denies workers, from a child.
 *
 * The worker inherits no preload and no environment of the program: the build
 * waits for it, and a preload would run once more for every build.
 *
 * Initialization is acknowledged before success. Later inaccessible record
 * writes can still stop freshness, so collection retains its conservative grace
 * and uncertainty policy rather than claiming perfect liveness.
 *
 * Node's permission model can deny Worker construction while still allowing the
 * child process required for `go build`. The fallback inherits only the low
 * standard descriptors and checks its parent PID. An IPC channel would allocate
 * another high descriptor and recreate Darwin's spawn EBADF limit. A dead
 * parent that nobody collects stays a zombie and still answers signal zero, but
 * POSIX reparents the heartbeat when its parent exits, so a changed parent id
 * ends it as well; Windows never reparents.
 *
 * @param file The record to refresh.
 * @param interval Milliseconds between refreshes, and the most a start may
 *   take.
 * @param system How a worker and a child process start.
 * @returns The release of the refresher, or `undefined` when neither started.
 *   Stopping requests termination and never throws: an opted-in owner joins the
 *   closure and receives a refused termination as a rejection.
 * @evidence contracts/common.md#principled-implementation A blocked thread cannot refresh its own record, so another thread or process does; a start counts only once the refresher itself acknowledged it.
 * @evidence contracts/common.md#clear-and-simple-design The worker is tried first and the child second, each with its own acknowledgment, behind one release.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unacknowledged refresher is stopped and reported as unavailable; a refused termination reaches the owner instead of disappearing.
 * @evidence contracts/common.md#meaningful-documentation The prose explains the fallback, its descriptors and how it notices a dead parent; the parameters and the result are described.
 * @evidence contracts/portability.md#os-neutral-implementation Node's worker, process and file-time interfaces serve every platform; the reparenting check adds the POSIX evidence and changes nothing on Windows.
 * @evidence contracts/performance.md#efficient-algorithms One thread or process sleeps between single time updates; a start polls at most one interval.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every task needs its own refresher; the record keeps the started one.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the returned release. Without an owner the refresher is unreferenced; the child also ends with its parent, with a complete record and with a removed one.
 */
export function startGoBuildCacheHeartbeat(
  file: string,
  interval: number = 5_000,
  system: {
    worker: (script: string, options: WorkerOptions) => Worker;
    child: (
      command: string,
      args: readonly string[],
      options: SpawnOptions,
    ) => ChildProcess;
  } = {
    worker: (script, options) => new Worker(script, options),
    child: spawn,
  },
): { stop: () => void } | undefined {
  const control = new SharedArrayBuffer(4);
  const state = new Int32Array(control);
  const end = (): void => {
    Atomics.store(state, 0, 2);
    Atomics.notify(state, 0);
  };
  try {
    const worker = system.worker(WORKER, {
      eval: true,
      execArgv: [],
      env: {},
      workerData: { control, file, interval },
    });
    const owned = OwnedSynchronousProcess.track(
      new Promise<void>((resolve) => worker.once("exit", () => resolve())),
    );
    worker.on("error", end);
    if (!owned) worker.unref();
    const stop = (): void => {
      end();
      retire(() => worker.terminate());
    };
    HeldTerminationSignals.wait(state, 0, 0, interval);
    if (Atomics.load(state, 0) === 1) return { stop };
    stop();
  } catch {}

  const ready = `${file}.heartbeat-${crypto.randomBytes(16).toString("hex")}`;
  let stop: (() => void) | undefined;
  try {
    const args = [
      "-e",
      CHILD,
      file,
      String(interval),
      String(process.pid),
      ready,
    ];
    const trace = E2ETrace.begin(
      process.execPath,
      args,
      {},
      "go-cache-heartbeat",
    );
    const child = system.child(process.execPath, args, {
      stdio: [0, 1, 2],
      windowsHide: true,
    });
    const release = () => retire(() => child.kill());
    // A child that did not start has no process id of its own to signal.
    if (child.pid !== undefined) stop = release;
    const owned = OwnedSynchronousProcess.track(
      new Promise<void>((resolve) => child.once("close", () => resolve())),
    );
    // Capture this promise while the lexical scope is installed: these events
    // run after the synchronous callback restores its scope.
    const failure = new Promise<void>((resolve, reject) => {
      child.on("error", (error) => {
        // A failed spawn can fall back to unavailable. A launched child's
        // control failure must reach its owner even if it later closes.
        if (child.pid !== undefined) reject(error);
      });
      child.once("close", () => resolve());
    });
    retire(() => failure);
    E2ETrace.asynchronous(trace, child);
    if (!owned) child.unref();
    if (child.pid === undefined) return undefined;
    const deadline = performance.now() + interval;
    while (!fs.existsSync(ready)) {
      if (performance.now() >= deadline) {
        release();
        return undefined;
      }
      HeldTerminationSignals.wait(state, 0, Atomics.load(state, 0), 10);
    }
    return { stop: release };
  } catch {
    stop?.();
    return undefined;
  } finally {
    try {
      fs.rmSync(ready, { force: true });
    } catch {}
  }
}

/**
 * Give the owner what a termination request answers, a throw as a rejection,
 * without an unhandled rejection where nobody owns it. A kill request never
 * replaces the independently tracked close.
 */
function retire(request: () => unknown): void {
  let retirement: Promise<unknown>;
  try {
    retirement = Promise.resolve(request());
  } catch (error) {
    retirement = Promise.reject(error);
  }
  OwnedSynchronousProcess.track(retirement);
  void retirement.catch(() => undefined);
}

/** The worker: acknowledge, then refresh until the control cell changes. */
const WORKER = [
  'const fs = process.getBuiltinModule("node:fs");',
  'const { workerData } = process.getBuiltinModule("node:worker_threads");',
  "const state = new Int32Array(workerData.control);",
  "Atomics.store(state, 0, 1);",
  "Atomics.notify(state, 0);",
  "for (;;) {",
  "  const result = Atomics.wait(state, 0, 1, workerData.interval);",
  '  if (result !== "timed-out" || Atomics.load(state, 0) !== 1) break;',
  "  try {",
  "    const now = new Date();",
  "    fs.utimesSync(workerData.file, now, now);",
  "  } catch {}",
  "}",
].join("\n");

/** The child: refresh until the parent ends or the record completes or goes. */
const CHILD = [
  'const fs = require("node:fs");',
  "const file = process.argv[1];",
  "const interval = Number(process.argv[2]);",
  "const parent = Number(process.argv[3]);",
  "const ready = process.argv[4];",
  "const timer = setInterval(() => {",
  "  try { if (process.ppid !== parent) throw 0; process.kill(parent, 0); } catch { clearInterval(timer); process.exit(0); }",
  "  try {",
  '    if (JSON.parse(fs.readFileSync(file, "utf8")).status === "complete") {',
  "      clearInterval(timer); process.exit(0);",
  "    }",
  "    const now = new Date();",
  "    fs.utimesSync(file, now, now);",
  '  } catch (error) { if (error.code === "ENOENT") { clearInterval(timer); process.exit(0); } }',
  "}, interval);",
  'try { fs.writeFileSync(ready, "ready", { flag: "wx" }); }',
  "catch { clearInterval(timer); process.exit(1); }",
].join("\n");
