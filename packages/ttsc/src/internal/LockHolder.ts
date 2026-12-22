import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { ProcessIdentity } from "./ProcessIdentity";

/**
 * How the holder of a fenced directory lock shows that it still lives, and how
 * a waiter finds out that it does not.
 *
 * The owner record inside a generation names the holder, but its pid cannot
 * always be asked. The holder therefore keeps a small file
 * `holder-<generation>` beside its generation while it holds the lock:
 *
 * - Windows and macOS let a process open a file so that no other can, and free it
 *   when the process ends, however it ends. A pid that is in use while the file
 *   is free belongs to another process. On Linux the owner record's start time
 *   shows the same.
 * - A waiter on another process table, such as another container on the same
 *   volume, watches the file's modification time. A holder that works for long
 *   renews it from a thread of its own, because a build blocks the main one
 *   ({@link sustain}). The waiter takes the lock only after it has itself seen
 *   no change for {@link SILENCE_MS}. It compares no clocks, and only time
 *   during which it looked counts, so a machine that slept does not end a live
 *   holder.
 *
 * An empty or missing file promises no signs: the holder is an earlier version,
 * or it could not start its thread. Its lock is given up on another process
 * table only once its last trace is {@link UNSIGNED_AGE_MS} old by the clock of
 * the filesystem that holds it.
 *
 * A stopped holder on another process table cannot be told from an ended one. If
 * it continues after its lock was taken, the lock's own fence keeps it from
 * retiring its successor.
 *
 * @evidence contracts/common.md#principled-implementation Within a process table the kernel answers, by start time or by an exclusively opened file it frees with the process; across tables only the holder's own signs, watched by the waiter itself, end a wait.
 * @evidence contracts/common.md#clear-and-simple-design One file per held generation carries both proofs, and one namespace owns its creation, renewal, observation and removal for the plugin and the dependency lock.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing files, refused opens and an unproven silence all keep the holder; no clock of another host is compared.
 * @evidence contracts/common.md#meaningful-documentation The prose states each proof, the promise a nonempty file makes, the two limits and what happens to a holder that was only stopped.
 * @evidence contracts/portability.md#os-neutral-implementation Exclusive opening uses libuv's documented flag where the platform has it; elsewhere the record's start time decides, and the renewal works through Node's file times everywhere.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Holding and observing are effects and current facts, not results to reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Each operation states what it holds and frees.
 */
export namespace LockHolder {
  /**
   * Silence, seen by one waiter, that ends a holder which promised signs. It is
   * longer than a network filesystem may serve an old modification time from
   * its cache, a minute by default.
   */
  export const SILENCE_MS = 120_000;

  /** Age of the last trace that ends a holder which promised no signs. */
  export const UNSIGNED_AGE_MS = 60 * 60 * 1000;

  /**
   * What an owner record says about the file, for the record's writer: whether
   * this system frees it with the process.
   *
   * @evidence contracts/common.md#principled-implementation The record states the proof its writer can give, so a reader never expects it from another system or an earlier version.
   * @evidence contracts/common.md#clear-and-simple-design One optional member, spread into the record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A system without the capability claims nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary states who uses the member and what it claims.
   * @evidence contracts/portability.md#os-neutral-implementation The platforms with libuv's exclusive-open flag are named; all others leave the member out.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A constant selects no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant is computed once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A constant holds no resource.
   */
  export const RECORD: { held?: true } =
    process.platform === "win32" || process.platform === "darwin"
      ? { held: true }
      : {};

  /**
   * Show the first sign for a generation this process has just taken. It
   * suffices for brief work, so an uncontended lock costs no thread. A holder
   * that returns to its event loop and keeps the lock is sustained by itself
   * after {@link SUSTAIN_AFTER_MS}. Failures leave the lock without signs, which
   * only makes waiters on other process tables wait longer.
   *
   * @param lockDir The lock's directory.
   * @param generation The generation this process holds.
   * @evidence contracts/common.md#principled-implementation The first sign covers all work shorter than the silence that ends a holder; longer work is sustained by its caller or, with a running event loop, by the timer.
   * @evidence contracts/common.md#clear-and-simple-design Create the file, promise signs, and arrange their renewal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused file leaves no promise behind instead of an unkept one.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the sign covers, when renewal starts and what a failure costs.
   * @evidence contracts/portability.md#os-neutral-implementation The exclusive flag is added where the platform has it; creation is exclusive by name everywhere.
   * @evidence contracts/performance.md#efficient-algorithms One small file and one timer.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each generation needs its own signs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One descriptor and one unreferenced timer stay until {@link drop}, and end with the process otherwise.
   */
  export function hold(lockDir: string, generation: string): void {
    let descriptor: number;
    try {
      descriptor = fs.openSync(
        holderFile(lockDir, generation),
        fs.constants.O_RDWR |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          EXCLUSIVE,
      );
    } catch {
      return;
    }
    const timer = setTimeout(
      () => sustain(lockDir, generation),
      SUSTAIN_AFTER_MS,
    );
    timer.unref();
    held.set(generation, { descriptor, stop: () => clearTimeout(timer) });
    try {
      fs.writeSync(descriptor, "signs\n");
    } catch {
      // An empty file promises nothing.
    }
  }

  /**
   * Renew the signs of a held generation until {@link drop}. Call it before work
   * that may block this thread for minutes, such as a build or deleting a large
   * tree. Does nothing when they are renewed already or were never shown.
   *
   * @evidence contracts/common.md#principled-implementation Lasting work keeps the promise its file makes; when no thread can start, the promise is withdrawn before the work begins.
   * @evidence contracts/common.md#clear-and-simple-design The caller that knows its work lasts says so at that place; the renewal replaces the pending timer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed start withdraws the promise instead of leaving waiters to misread the silence.
   * @evidence contracts/common.md#meaningful-documentation The prose names the callers and the calls that do nothing.
   * @evidence contracts/portability.md#os-neutral-implementation The renewal and the truncation use Node's own operations.
   * @evidence contracts/performance.md#efficient-algorithms One thread start, once per generation; nothing waits for the thread.
   * @evidence contracts/performance.md#reuse-equivalent-work A renewal that runs already is kept.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unreferenced thread ends with {@link drop} or the process.
   */
  export function sustain(lockDir: string, generation: string): void {
    const own = held.get(generation);
    if (own === undefined || own.sustained === true) return;
    own.sustained = true;
    own.stop();
    const stop = renew(holderFile(lockDir, generation));
    own.stop = stop ?? (() => undefined);
    if (stop === undefined)
      try {
        fs.ftruncateSync(own.descriptor);
      } catch {
        // The file keeps a promise that only the length of the work can break.
      }
  }

  /**
   * End the signs of a generation that is no longer held: by its holder, or by
   * the process that took the lock from it.
   *
   * @evidence contracts/common.md#principled-implementation The file goes only after its generation left the held place, so no waiter ever sees a held generation lose its signs.
   * @evidence contracts/common.md#clear-and-simple-design One removal serves release and recovery.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only this process's own descriptor and thread are ended; a file that cannot be removed stays without effect.
   * @evidence contracts/common.md#meaningful-documentation The summary names both callers.
   * @evidence contracts/portability.md#os-neutral-implementation The descriptor is closed before the removal, which Windows would refuse otherwise.
   * @evidence contracts/performance.md#efficient-algorithms One lookup, one close and one removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Frees the descriptor, the thread, the file and the waiter's own memory of the lock.
   */
  export function drop(lockDir: string, generation: string): void {
    const own = held.get(generation);
    held.delete(generation);
    watched.delete(lockDir);
    own?.stop();
    try {
      if (own !== undefined) fs.closeSync(own.descriptor);
    } catch {
      // Closed already.
    }
    try {
      fs.rmSync(holderFile(lockDir, generation), { force: true });
    } catch {
      // It names a generation nobody can hold again.
    }
  }

  /**
   * Why the holder of a generation certainly ended or has to be given up, or
   * `undefined` while it may live.
   *
   * @param props.lockDir The lock's directory.
   * @param props.generation The generation it holds.
   * @param props.owner Its owner record, with the `held` member the record had.
   * @param props.traces Files the holder wrote, the owner record first. Only a
   *   holder that promised no signs is judged by their age.
   * @param props.now A steady or wall clock in milliseconds.
   * @evidence contracts/common.md#principled-implementation Absence decides first, then the freed file for a reused pid; only a holder on another process table is judged by silence, and only by silence this process saw itself.
   * @evidence contracts/common.md#clear-and-simple-design The observation of the recorded process selects one of three proofs, and the answer carries its reason for the caller's message.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every inconclusive answer keeps the holder, and a changed sign starts the watch anew.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each fact is used for.
   * @evidence contracts/portability.md#os-neutral-implementation Any refusal to open the file keeps the holder, whatever code the platform gives.
   * @evidence contracts/performance.md#efficient-algorithms One probe and at most one open or one stat for each poll; the age check for an unsigned holder runs once per watch.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness is observed anew at every poll; the watch keeps history, not an answer.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One small watch per lock directory held on another process table, until the lock changes hands here or the process ends.
   */
  export function ended(props: {
    lockDir: string;
    generation: string;
    owner: ProcessIdentity.IOwner & { held?: boolean };
    traces: readonly string[];
    now?: number;
  }): string | undefined {
    const { result } = ProcessIdentity.observe(props.owner);
    if (result === "absent") return "is no longer running";
    const file = holderFile(props.lockDir, props.generation);
    if (result === "remote")
      return silence(props.lockDir, file, props.traces, props.now);
    return props.owner.held === true && isFree(file)
      ? "is no longer running"
      : undefined;
  }
}

/** How long a lock is held before its signs are renewed without being asked. */
const SUSTAIN_AFTER_MS = 30_000;

/** Renewals a waiter may miss before the silence ends its holder: 24. */
const RENEWAL_MS = 5_000;

/** The most one look adds to a silence, so a sleeping waiter adds nothing. */
const MAX_LOOK_GAP_MS = 1_000;

/**
 * Open flags that keep every other process from opening the file until this one
 * closes it or ends: libuv's `UV_FS_O_EXLOCK`, which Node passes through but
 * does not name. macOS waits for the lock without `O_NONBLOCK`.
 */
const EXCLUSIVE =
  process.platform === "win32"
    ? 0x10000000
    : process.platform === "darwin"
      ? 0x20 | fs.constants.O_NONBLOCK
      : 0;

/** macOS `O_SHLOCK`: refused while a holder has the file, shared by readers. */
const SHARED =
  process.platform === "darwin" ? 0x10 | fs.constants.O_NONBLOCK : 0;

/** The files this process holds, by generation, and what ends their renewal. */
const held = new Map<
  string,
  { descriptor: number; stop: () => void; sustained?: boolean }
>();

/** What this process saw of a holder on another process table, by lock. */
const watched = new Map<
  string,
  { sign: string; at: number; silentMs: number; unsignedEnded?: boolean }
>();

function holderFile(lockDir: string, generation: string): string {
  return path.join(lockDir, `holder-${generation}`);
}

/** Whether nobody holds the file. Any refusal, also a missing file, is no. */
function isFree(file: string): boolean {
  let descriptor: number;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | SHARED);
  } catch {
    return false;
  }
  fs.closeSync(descriptor);
  return true;
}

/** {@link LockHolder.ended} for a holder on another process table. */
function silence(
  lockDir: string,
  file: string,
  traces: readonly string[],
  now: number = performance.now(),
): string | undefined {
  let stats: fs.Stats | undefined;
  try {
    stats = fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
  const sign = `${file}:${stats?.mtimeMs}:${stats?.size}`;
  const watch = watched.get(lockDir);
  if (watch?.sign !== sign) {
    watched.set(lockDir, { sign, at: now, silentMs: 0 });
    return undefined;
  }
  watch.silentMs += Math.min(Math.max(0, now - watch.at), MAX_LOOK_GAP_MS);
  watch.at = now;
  if (stats !== undefined && stats.size !== 0)
    return watch.silentMs >= LockHolder.SILENCE_MS
      ? "belongs to another process table and has shown no sign of life for two minutes"
      : undefined;
  watch.unsignedEnded ??= isOutlived(lockDir, traces);
  return watch.unsignedEnded
    ? "belongs to another process table and left no trace for an hour"
    : undefined;
}

/**
 * Whether the last of `traces` is older than the limit by the filesystem's own
 * clock, which a file written now tells.
 */
function isOutlived(lockDir: string, traces: readonly string[]): boolean {
  const clock = path.join(lockDir, `clock-${crypto.randomUUID()}`);
  try {
    const last = Math.max(
      ...traces.map(
        (file) =>
          fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity,
      ),
    );
    fs.writeFileSync(clock, "", { flag: "wx" });
    return (
      Number.isFinite(last) &&
      fs.statSync(clock).mtimeMs - last > LockHolder.UNSIGNED_AGE_MS
    );
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(clock, { force: true });
    } catch {
      // An empty file nobody reads.
    }
  }
}

/**
 * Renew the file's modification time from a thread of its own, at once and then
 * at every interval, until the returned function is called. The thread inherits
 * no preload and no environment of the program, never keeps the process alive,
 * and starts while the main thread is already blocked. `undefined` when no
 * thread may start, which Node reports at once.
 */
function renew(file: string): (() => void) | undefined {
  const control = new SharedArrayBuffer(4);
  try {
    const worker = new Worker(
      [
        'const fs = process.getBuiltinModule("node:fs");',
        'const { workerData } = process.getBuiltinModule("node:worker_threads");',
        "const state = new Int32Array(workerData.control);",
        "do {",
        "  try {",
        "    const now = new Date();",
        "    fs.lutimesSync(workerData.file, now, now);",
        "  } catch {}",
        '} while (Atomics.wait(state, 0, 0, workerData.interval) === "timed-out");',
      ].join("\n"),
      {
        eval: true,
        execArgv: [],
        env: {},
        workerData: { control, file, interval: RENEWAL_MS },
      },
    );
    worker.on("error", () => undefined);
    worker.unref();
  } catch {
    return undefined;
  }
  return () => {
    const state = new Int32Array(control);
    Atomics.store(state, 0, 1);
    Atomics.notify(state, 0);
  };
}
