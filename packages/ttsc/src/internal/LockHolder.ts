import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";

import type { LockFiles } from "../system/lock/LockFiles";
import { ProcessIdentity } from "../system/process/ProcessIdentity";

/**
 * How the holder of a fenced directory lock shows that it still lives, and how
 * a waiter finds out that it does not.
 *
 * The owner record inside a generation names the holder, but its pid cannot
 * always be asked. The holder therefore keeps a small file
 * `holder-<generation>` beside its generation while it holds the lock:
 *
 * - Windows and macOS let a process open a file so that no other can, and free it
 *   when the process ends, however it ends. The holder also closes the file
 *   after its work ends if retirement fails. On Linux the owner record's start
 *   time detects pid reuse but cannot prove task completion.
 * - A waiter on another process table, such as another container on the same
 *   volume, watches the file's modification time. The holder's event loop
 *   renews it. Work that blocks the loop for long renews it from a thread of
 *   its own if its lock must not be lost ({@link sustain}). The waiter takes the
 *   lock only after it has itself seen no change for {@link SILENCE_MS}. It
 *   compares no clocks, and only time during which it looked counts, so a
 *   machine that slept does not end a live holder.
 *
 * An empty or missing file promises no signs: the holder is an earlier version,
 * it could not start its thread, or it ended before it wrote the file. Its lock
 * is given up on another process table only once its last trace is
 * {@link UNSIGNED_AGE_MS} old by the clock of the filesystem that holds it. Work
 * that may run twice does not wait for that: there the silence of the traces
 * counts like the silence of the signs.
 *
 * A stopped or blocked holder on another process table cannot be told from an
 * ended one. If it continues after its lock was taken, the lock's own fence
 * keeps it from retiring its successor.
 *
 * A Go plugin build and the deletion of a tree start the thread. The compile of
 * a `ttsx` run does not, because the thread would take about 14 MiB in every
 * run that compiles. The price is one duplicate compile, when two containers
 * share the cache, ask for the same build at once and it takes over
 * {@link SILENCE_MS}. Both builds are valid, because each run writes files of
 * its own and publishes them by a rename.
 *
 * @evidence contracts/common.md#principled-implementation Within a process table the kernel answers, by start time or by an exclusively opened file it frees with the process; across tables only the holder's own signs, watched by the waiter itself, end a wait.
 * @evidence contracts/common.md#clear-and-simple-design One file per held generation carries both proofs, and one namespace owns its creation, renewal, observation and removal for every directory lock.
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
   * this system frees it with the process. A reader therefore never expects
   * that proof from another system or an earlier version.
   */
  export const RECORD: { held?: true } =
    process.platform === "win32" || process.platform === "darwin"
      ? { held: true }
      : {};

  /**
   * Show the first sign for a generation this process has just taken, and renew
   * it from this thread's event loop until {@link drop}. That suffices for brief
   * work and for a holder that keeps the lock beside other work, so neither
   * costs a thread. Failures leave the lock without signs, which only makes
   * waiters on other process tables wait longer.
   *
   * @param lockDir The lock's directory.
   * @param generation The generation this process holds.
   * @param options.beatMs The time between two signs.
   * @param options.files The operations on the file.
   * @param options.repeat Starts the renewal and returns what ends it. The
   *   timer of the default keeps no process alive.
   * @evidence contracts/common.md#principled-implementation The first sign covers all work shorter than the silence that ends a holder, and the event loop covers a holder that lets it run; work that blocks the loop longer is sustained by its caller or accepts to lose the lock.
   * @evidence contracts/common.md#clear-and-simple-design Create the file, promise signs, and arrange their renewal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused file leaves no promise behind instead of an unkept one.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the signs cover, who renews them and what a failure costs.
   * @evidence contracts/portability.md#os-neutral-implementation The exclusive flag is added where the platform has it; creation is exclusive by name everywhere, and the renewal uses the open descriptor, which no exclusive opening refuses.
   * @evidence contracts/performance.md#efficient-algorithms One small file, and one change of its times at each interval.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each generation needs its own signs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One descriptor and one unreferenced timer stay until {@link drop}, and end with the process otherwise.
   */
  export function hold(
    lockDir: string,
    generation: string,
    options: {
      beatMs?: number;
      files?: LockFiles;
      repeat?: (beat: () => void, milliseconds: number) => () => void;
    } = {},
  ): void {
    const {
      beatMs = RENEWAL_MS,
      files = fs,
      repeat = repeatInterval,
    } = options;
    let descriptor: number;
    try {
      descriptor = files.openSync(
        holderFile(lockDir, generation),
        fs.constants.O_RDWR |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          EXCLUSIVE,
      );
    } catch {
      return;
    }
    const stop = repeat(() => {
      try {
        const now = new Date();
        files.futimesSync(descriptor, now, now);
      } catch {
        // The next interval tries again.
      }
    }, beatMs);
    held.set(generation, { beatMs, descriptor, files, stop });
    try {
      files.writeSync(descriptor, "signs\n");
    } catch {
      // An empty file promises nothing.
    }
  }

  /**
   * Renew the signs of a held generation from a thread of its own until
   * {@link drop}. Call it before work that may block this thread for minutes and
   * must not lose its lock, such as a Go plugin build or deleting a large tree.
   * Does nothing when a thread renews them already or none were shown.
   *
   * @param lockDir The lock's directory.
   * @param generation The generation this process holds.
   * @param start Starts the renewal of a file and returns what ends it, or
   *   `undefined` when no thread may start.
   * @evidence contracts/common.md#principled-implementation Lasting work keeps the promise its file makes; when no thread can start, the promise is withdrawn before the work begins.
   * @evidence contracts/common.md#clear-and-simple-design The caller that knows its work lasts says so at that place; the thread replaces the timer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed start withdraws the promise instead of leaving waiters to misread the silence.
   * @evidence contracts/common.md#meaningful-documentation The prose names the callers and the calls that do nothing.
   * @evidence contracts/portability.md#os-neutral-implementation The renewal and the truncation use Node's own operations.
   * @evidence contracts/performance.md#efficient-algorithms One thread start, once per generation; nothing waits for the thread.
   * @evidence contracts/performance.md#reuse-equivalent-work A renewal that runs already is kept.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unreferenced thread ends with {@link drop} or the process.
   */
  export function sustain(
    lockDir: string,
    generation: string,
    start: (file: string, beatMs: number) => (() => void) | undefined = renew,
  ): void {
    const own = held.get(generation);
    if (own === undefined || own.sustained === true) return;
    own.sustained = true;
    own.stop();
    const stop = start(holderFile(lockDir, generation), own.beatMs);
    own.stop = stop ?? (() => undefined);
    if (stop === undefined)
      try {
        own.files.ftruncateSync(own.descriptor);
      } catch {
        // The file keeps a promise that only the length of the work can break.
      }
  }

  /**
   * Stop this process's renewals after the protected work ends. Leave the file
   * in place when the holder could not confirm retirement (#3387).
   *
   * @evidence contracts/common.md#principled-implementation A finished task no longer needs renewal. A waiter can still observe the closed file or its age.
   * @evidence contracts/common.md#clear-and-simple-design Stopping local work is separate from removing a sign after retirement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only this process's recorded generation can have its renewal stopped here.
   * @evidence contracts/common.md#meaningful-documentation The summary states the completion precondition and what stays on disk.
   * @evidence contracts/portability.md#os-neutral-implementation Node closes the original descriptor without following a possibly replaced path.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup, deletion, stop request and close suffice.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Stopping a renewal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The timer stops or the worker receives its stop request. The descriptor close is best effort.
   */
  export function stop(generation: string): void {
    const own = held.get(generation);
    if (own === undefined) return;
    held.delete(generation);
    own.stop();
    try {
      own.files.closeSync(own.descriptor);
    } catch {
      // Closed already.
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
  export function drop(
    lockDir: string,
    generation: string,
    files: LockFiles = fs,
  ): void {
    stop(generation);
    watched.delete(lockDir);
    try {
      files.rmSync(holderFile(lockDir, generation), { force: true });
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
   *   Without a usable record nobody can be asked, so the holder is judged like
   *   one on another process table.
   * @param props.traces Files the holder wrote, the owner record first. Only a
   *   holder that promised no signs is judged by them.
   * @param props.now A steady or wall clock in milliseconds.
   * @param props.silence How long a holder that promised signs may show none.
   *   `alsoLocal` ends by it a holder this process can ask as well, and one
   *   that promised no signs and changes none of its traces. Only a lock whose
   *   wrong takeover costs no more than repeated work may allow that.
   * @param props.files The operations on the files.
   * @evidence contracts/common.md#principled-implementation Absence decides first, then the freed file for a reused pid; silence judges a holder nobody here can ask, and another one only where the lock allows it, and only silence this process saw itself counts.
   * @evidence contracts/common.md#clear-and-simple-design The observation of the recorded process selects one of three proofs, and the answer carries its reason for the caller's message.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every inconclusive answer keeps the holder, and a changed sign starts the watch anew.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each fact is used for.
   * @evidence contracts/portability.md#os-neutral-implementation Any refusal to open the file keeps the holder, whatever code the platform gives.
   * @evidence contracts/performance.md#efficient-algorithms A remote poll reads one sign. An unsigned holder adds one stat per trace, and where only its age ends it one filesystem clock probe, at most once per renewal interval while kept.
   * @evidence contracts/performance.md#reuse-equivalent-work Only a decision to wait can carry over, for one renewal interval under the same sign. Reclamation always requires fresh evidence.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One small watch per lock directory held on another process table, until the lock changes hands here or the process ends.
   */
  export function ended(props: {
    lockDir: string;
    generation: string;
    owner?: ProcessIdentity.IOwner & { held?: boolean };
    traces: readonly string[];
    now?: number;
    silence?: { ms: number; alsoLocal?: true };
    files?: LockFiles;
  }): string | undefined {
    const { files = fs, now = performance.now(), owner } = props;
    const result = owner && ProcessIdentity.observe(owner).result;
    if (result === "absent") return "is no longer running";
    const file = holderFile(props.lockDir, props.generation);
    const askable = result !== undefined && result !== "remote";
    if (askable && owner?.held === true && isFree(file, files))
      return "is no longer running";
    if (askable && props.silence?.alsoLocal !== true) return undefined;
    const reason = silence({
      alsoUnsigned: props.silence?.alsoLocal === true,
      file,
      files,
      limitMs: props.silence?.ms ?? SILENCE_MS,
      lockDir: props.lockDir,
      now,
      traces: props.traces,
    });
    return reason !== undefined && result === "remote"
      ? `belongs to another process table and ${reason}`
      : reason;
  }

  /**
   * Whether the last sign or trace of a holder is older than `ageMs` by the
   * clock of the filesystem that holds them, which a file written now tells.
   *
   * This compares two dates and watches nothing. Only a lock whose wrong
   * takeover costs no more than repeated work may be taken for it, and only at
   * an age beyond any work under it.
   *
   * @param traces Files the holder wrote, besides its signs.
   * @evidence contracts/common.md#principled-implementation One filesystem dates both files, so no clocks of two hosts are compared.
   * @evidence contracts/common.md#clear-and-simple-design The answer needs one look, for a collector that does not wait.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without any dated trace, or when the clock cannot be asked, the holder is kept.
   * @evidence contracts/common.md#meaningful-documentation The prose states which locks may use the answer and at what age.
   * @evidence contracts/portability.md#os-neutral-implementation Modification times are read through Node on every system.
   * @evidence contracts/performance.md#efficient-algorithms One stat for each trace, and one file that is written and removed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Age changes with time.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The file that tells the clock is removed before the answer.
   */
  export function forgotten(
    lockDir: string,
    generation: string,
    traces: readonly string[],
    ageMs: number,
    files: LockFiles = fs,
  ): boolean {
    return isOutlived(
      lockDir,
      [holderFile(lockDir, generation), ...traces],
      ageMs,
      files,
    );
  }
}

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

/** `O_SHLOCK` of macOS: refused while a holder has the file. */
const SHARED =
  process.platform === "darwin" ? 0x10 | fs.constants.O_NONBLOCK : 0;

/** The files this process holds, by generation, and what ends their renewal. */
const held = new Map<
  string,
  {
    beatMs: number;
    descriptor: number;
    files: LockFiles;
    stop: () => void;
    sustained?: boolean;
  }
>();

/** Maximum abandoned lock directories retained in `watched`. */
const MAX_WATCHED = 256;

/** What this process saw of a holder it judges by silence, by lock. */
const watched = new Map<
  string,
  { sign: string; at: number; silentMs: number; keptAt?: number }
>();

function holderFile(lockDir: string, generation: string): string {
  return path.join(lockDir, `holder-${generation}`);
}

/** Renew from the event loop, with a timer that keeps no process alive. */
function repeatInterval(beat: () => void, milliseconds: number): () => void {
  const timer = setInterval(beat, milliseconds);
  timer.unref();
  return () => clearInterval(timer);
}

/** Whether nobody holds the file. Any refusal, also a missing file, is no. */
function isFree(file: string, files: LockFiles): boolean {
  let descriptor: number;
  try {
    descriptor = files.openSync(file, fs.constants.O_RDONLY | SHARED);
  } catch {
    return false;
  }
  files.closeSync(descriptor);
  return true;
}

/** {@link LockHolder.ended} for a holder that only its signs can end. */
function silence(props: {
  /** The same silence ends a holder that promised no signs. */
  alsoUnsigned: boolean;
  file: string;
  files: LockFiles;
  limitMs: number;
  lockDir: string;
  now: number;
  traces: readonly string[];
}): string | undefined {
  const { alsoUnsigned, file, files, limitMs, lockDir, now, traces } = props;
  const state = (place: string): string | undefined => {
    const stats = files.statSync(place, { throwIfNoEntry: false });
    return stats && `${stats.mtimeMs}:${stats.size}`;
  };
  let signed: boolean;
  let sign: string;
  try {
    const own = state(file);
    signed = own !== undefined && !own.endsWith(":0");
    sign = [
      file,
      own,
      // What it writes is all that such a holder shows.
      ...(alsoUnsigned && !signed ? traces.map(state) : []),
    ].join(":");
  } catch {
    return undefined;
  }
  const watch = watched.get(lockDir);
  if (watch?.sign !== sign) {
    watched.delete(lockDir);
    if (watched.size >= MAX_WATCHED) {
      const oldest = watched.keys().next().value;
      if (oldest !== undefined) watched.delete(oldest);
    }
    watched.set(lockDir, { sign, at: now, silentMs: 0 });
    return undefined;
  }
  watch.silentMs += Math.min(Math.max(0, now - watch.at), MAX_LOOK_GAP_MS);
  watch.at = now;
  if (signed || alsoUnsigned)
    return watch.silentMs >= limitMs
      ? `has shown no sign of life for ${limitMs / 1000} seconds`
      : undefined;
  // A build can write diagnostics without changing its empty holder file
  // (#3460). Recheck before every takeover. While waiting, probe the filesystem
  // clock at the rate of a holder's renewals, even after a failed probe.
  if (
    watch.keptAt !== undefined &&
    now >= watch.keptAt &&
    now - watch.keptAt < RENEWAL_MS
  )
    return undefined;
  if (isOutlived(lockDir, traces, LockHolder.UNSIGNED_AGE_MS, files))
    return "left no trace for an hour";
  watch.keptAt = now;
  return undefined;
}

/**
 * Whether the last of `traces` is older than `ageMs` by the filesystem's own
 * clock, which a file written now tells.
 */
function isOutlived(
  lockDir: string,
  traces: readonly string[],
  ageMs: number,
  files: LockFiles,
): boolean {
  const clock = path.join(lockDir, `clock-${crypto.randomUUID()}`);
  try {
    const last = Math.max(
      ...traces.map(
        (file) =>
          files.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -Infinity,
      ),
    );
    files.writeFileSync(clock, "", { flag: "wx" });
    return (
      Number.isFinite(last) && files.statSync(clock).mtimeMs - last > ageMs
    );
  } catch {
    return false;
  } finally {
    try {
      files.rmSync(clock, { force: true });
    } catch {
      // An empty file nobody reads.
    }
  }
}

/**
 * Renew the file's modification time from a thread of its own, at once and then
 * every `beatMs`, until the returned function is called. The thread inherits no
 * preload and no environment of the program, never keeps the process alive, and
 * starts while the main thread is already blocked. `undefined` when no thread
 * may start, which Node reports at once.
 */
function renew(file: string, beatMs: number): (() => void) | undefined {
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
        workerData: { control, file, interval: beatMs },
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
