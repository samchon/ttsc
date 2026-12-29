import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { prepareProjectRecordDirectory } from "./prepareProjectRecordDirectory";
import { privateProjectRecordAvailable } from "./privateProjectRecordAvailable";

/**
 * The files a build host watches in place of a project's record.
 *
 * The record (`projectRecordFile`) is rewritten by every delivery of a new
 * generation, while the host builds. A host that depends on it runs again
 * because of its own build (samchon/ttsc#2669), and runs every module, since
 * all of them share the one file. These files stand beside the record and hold
 * no state. A delivery only creates the missing ones. They move when modules
 * must run:
 *
 * - `<record>.signal` runs every module of the project;
 * - `<record>.<module>.signal` runs one module.
 *
 * Each starts with a random text that never repeats, so a file that was removed
 * and created again never equals what a host remembers. The module's path
 * follows it, which lets a session move the files of modules that its host
 * restored from a cache and never delivered.
 *
 * A new file is dated before the process started. A host distrusts a dependency
 * written after its build began: webpack would neither keep the module in its
 * cache nor finish without a second build.
 *
 * Worker processes of one host each hear a change, while only one of them runs
 * the module. The one that ran it leaves the text it answered in
 * `<signal>.ack`, with the text of the project's signal, and the others stop
 * asking.
 *
 * @evidence contracts/common.md#principled-implementation A dependency file moves only when its modules must run, and delivery never writes one that exists.
 * @evidence contracts/common.md#clear-and-simple-design One owner names, creates, moves, lists and removes the files; which of them to move is the bridge's decision.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A link or directory in place of a signal is refused, and a failed write is reported to the caller instead of counted as a move.
 * @evidence contracts/common.md#meaningful-documentation The prose gives the reason for separate files, their content, their date and the acknowledgement.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths, exclusive creation and in-place writes behave alike on Windows and POSIX. Module spellings are hashed as the host gave them, without a case policy.
 * @evidence contracts/performance.md#efficient-algorithms A move writes 36 bytes. Listing reads one directory, and only the files whose module the caller cannot name.
 * @evidence contracts/performance.md#reuse-equivalent-work A delivery that finds its files pays one metadata read for each, and a listing reads only the files its caller has not seen.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Every descriptor closes in a finally block. One signal remains per delivered module that still exists; listing drops the others, and removal follows the record.
 */
export namespace projectSignals {
  /**
   * The file that runs every module of the record's project.
   *
   * @evidence contracts/common.md#principled-implementation The name follows from the record's own, so every process and session finds the same file.
   * @evidence contracts/common.md#clear-and-simple-design One expression; {@link recordOf} reads it back.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The name is computed whether or not the file exists, and creation stays with {@link ensure}.
   * @evidence contracts/common.md#meaningful-documentation The summary states which modules the file runs.
   * @evidence contracts/portability.md#os-neutral-implementation Only the extension of the native record path changes.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two short strings are joined.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Joining them again costs no more than keeping the name.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function ofProject(record: string): string {
    return `${stem(record)}${SUFFIX}`;
  }

  /**
   * The file that runs one module, named by the spelling its host uses.
   *
   * @evidence contracts/common.md#principled-implementation The resolved module path decides the name, so a later session finds the file of a module it never delivered.
   * @evidence contracts/common.md#clear-and-simple-design One digest between the record's name and the suffix.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A digest of 128 bits separates modules instead of a shortened path that two could share.
   * @evidence contracts/common.md#meaningful-documentation The summary states whose spelling names the file.
   * @evidence contracts/portability.md#os-neutral-implementation Hexadecimal digits are valid in every filesystem, and no case policy is assumed.
   * @evidence contracts/performance.md#efficient-algorithms One digest of one path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The bridge keeps the name with the module.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function ofModule(record: string, module: string): string {
    const name = crypto
      .createHash("sha256")
      .update(path.resolve(module))
      .digest("hex")
      .slice(0, 32);
    return `${stem(record)}.${name}${SUFFIX}`;
  }

  /**
   * Create a signal that is missing.
   *
   * @param module The module it runs, or an empty text for the project's.
   * @param creating Called just before a creation, and not for a signal that
   *   exists.
   * @param look Reads the metadata of a signal, or nothing if it is missing.
   * @throws When it cannot be created, or its path holds something else.
   * @evidence contracts/common.md#principled-implementation Exclusive creation leaves an existing signal untouched, so a delivery never makes its own host run again.
   * @evidence contracts/common.md#clear-and-simple-design Look, create, write and date one file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a file another process created meanwhile is accepted after a failed creation; every other failure reaches the caller.
   * @evidence contracts/common.md#meaningful-documentation Parameter and failures are stated, and the namespace explains the date.
   * @evidence contracts/portability.md#os-neutral-implementation The exclusive open flag and descriptor times behave alike on Windows and POSIX.
   * @evidence contracts/performance.md#efficient-algorithms A present signal costs one metadata read. Its directory is prepared only for a file to create.
   * @evidence contracts/performance.md#reuse-equivalent-work Every later delivery uses the file the first one created.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes in a finally block.
   */
  export function ensure(
    file: string,
    module: string,
    privateStorage = false,
    creating?: () => void,
    look: (file: string) => fs.Stats | undefined = lookAt,
  ): void {
    if (
      look(file)?.isFile() === true &&
      (!privateStorage || privateProjectRecordAvailable(file))
    )
      return;
    const target = path.join(
      prepareProjectRecordDirectory(path.dirname(file), privateStorage),
      path.basename(file),
    );
    const present = look(target);
    if (present?.isFile() === true) return;
    if (present !== undefined)
      throw new Error(`@ttsc/unplugin: unsafe project signal file: ${target}`);
    creating?.();
    let handle: number;
    try {
      handle = fs.openSync(target, "wx");
    } catch (error) {
      // Another process of the host created it first.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
      throw error;
    }
    try {
      fs.writeSync(handle, `${crypto.randomUUID()}\n${module}`);
      created = (created + 1) % 5_000;
      const past = (performance.timeOrigin - AGE_MS - created) / 1_000;
      fs.futimesSync(handle, past, past);
    } finally {
      fs.closeSync(handle);
    }
  }

  /**
   * Move a signal, so that whatever depends on it runs again.
   *
   * @returns Whether there was one to move. A missing signal stays missing,
   *   since no host depends on it.
   * @throws When an existing signal cannot be written.
   * @evidence contracts/common.md#principled-implementation A new random text changes the content and the modification time, whichever of the two a host compares.
   * @evidence contracts/common.md#clear-and-simple-design One look and one write in place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link, a directory or an unsafe private file is refused, and a failed write is never counted as a move.
   * @evidence contracts/common.md#meaningful-documentation Result and failure are stated, with why a missing signal stays missing.
   * @evidence contracts/portability.md#os-neutral-implementation Writing in place keeps the file a native watcher observes on every system.
   * @evidence contracts/performance.md#efficient-algorithms The write replaces the text at the start and leaves the module's path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each move is an event of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The writer closes its descriptor in a finally block.
   */
  export function move(file: string, privateStorage = false): boolean {
    const present = fs.lstatSync(file, { throwIfNoEntry: false });
    if (present === undefined) return false;
    if (
      !present.isFile() ||
      (privateStorage && !privateProjectRecordAvailable(file))
    )
      throw new Error(`@ttsc/unplugin: unsafe project signal file: ${file}`);
    overwrite(file, "r+", crypto.randomUUID());
    if (started !== undefined) {
      // The half millisecond shows a host that this disk keeps fine times.
      const before = (started - BEFORE_BUILD_MS + 0.5) / 1_000;
      fs.utimesSync(file, before, before);
    }
    return true;
  }

  /**
   * Date the signals that `action` moves before a build that began at `start`.
   *
   * Webpack and Rspack note the start of a build before any hook that could
   * move a signal for it. A move after that start looks like a change during
   * the build, which costs a second build and the cache of this one
   * (samchon/ttsc#2846). The date stays that close to the start because Rspack
   * takes only a file written after its cache was stored for a changed one.
   *
   * @param start Milliseconds since the epoch.
   * @evidence contracts/common.md#principled-implementation The host decides about every module after the action, so the moves precede the build in fact, and the date says so.
   * @evidence contracts/common.md#clear-and-simple-design One start holds for the moves of one synchronous call, whichever path makes them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only moves of the action are dated, and a later one keeps its own time, so a change during the build stays visible.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a later date costs in each host and why the earlier one is near.
   * @evidence contracts/portability.md#os-neutral-implementation File times are set through the native call that Windows and POSIX share.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment around the call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The start is dropped in a finally block.
   */
  export function beforeBuild(start: number, action: () => void): void {
    const previous = started;
    started = start;
    try {
      action();
    } finally {
      started = previous;
    }
  }

  /**
   * Add the module signals beside a record that `known` lacks, each with the
   * module it runs. One whose module no longer exists is removed instead. One
   * that cannot be read is added without a module.
   *
   * @param files Paths the caller knows to exist, usually a generation's
   *   inputs, asked for only when `known` lacks a signal (samchon/ttsc#2852).
   *   The signal of such a module is known by its name and is not opened
   *   (samchon/ttsc#2831).
   * @evidence contracts/common.md#principled-implementation The name of a signal is the digest of its module's path, and the path inside names a module that is not among the given files.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the directory adds to the caller's table.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A signal without a readable module stays listed without one, so its caller moves it instead of losing it.
   * @evidence contracts/common.md#meaningful-documentation The prose states what is added, what is removed and what an unreadable signal means.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths join the listed names, and a file another process holds is left for the next listing.
   * @evidence contracts/performance.md#efficient-algorithms One directory listing. An unknown signal costs one read and one existence check only when no given file has its name; the given files are collected and digested once, and only when a signal is unknown.
   * @evidence contracts/performance.md#reuse-equivalent-work A signal in `known` is neither read nor looked up again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the table, and signals of deleted modules leave the disk.
   */
  export function list(
    record: string,
    known: Map<string, string | undefined>,
    files: () => Iterable<string> = () => [],
  ): void {
    const directory = path.dirname(record);
    const prefix = `${path.basename(stem(record))}.`;
    let modules: Map<string, string> | undefined;
    let names: string[];
    try {
      names = fs.readdirSync(directory);
    } catch {
      return;
    }
    for (const name of names) {
      if (
        !name.startsWith(prefix) ||
        !name.endsWith(SUFFIX) ||
        name.length < prefix.length + SUFFIX.length
      )
        continue;
      const file = path.join(directory, name);
      if (known.has(file)) continue;
      modules ??= new Map(
        [...files()].map((input) => [
          path.basename(ofModule(record, input)),
          path.resolve(input),
        ]),
      );
      const given = modules.get(name);
      if (given !== undefined) {
        known.set(file, given);
        continue;
      }
      const module = text(file)?.slice(TOKEN_LENGTH + 1);
      if (module === undefined || module.length === 0)
        known.set(file, undefined);
      else if (fs.existsSync(module)) known.set(file, module);
      else discard(file);
    }
  }

  /**
   * Remove the signal of a module that no longer exists, and its answer.
   *
   * @evidence contracts/common.md#principled-implementation A module that is gone has no run left to ask for, and one created again gets a signal with another text.
   * @evidence contracts/common.md#clear-and-simple-design Two removals; whether the module is gone is the caller's to know.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the two named files are removed, and one that is held stays instead of failing the build.
   * @evidence contracts/common.md#meaningful-documentation The summary states what goes, and the comment what a held file costs.
   * @evidence contracts/portability.md#os-neutral-implementation The removal accepts a file already gone and one that Windows refuses to unlink.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two files are named and removed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A module vanishes once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources It keeps the number of signals at the number of living modules.
   */
  export function discard(file: string): void {
    for (const stale of [file, `${file}${ACKNOWLEDGED}`])
      try {
        fs.rmSync(stale, { force: true });
      } catch {
        // Held by another process; the next listing removes it.
      }
  }

  /**
   * Tell the host's other processes that a delivery answered this signal.
   *
   * @param generation The digest of the generation the module was delivered
   *   from.
   * @evidence contracts/common.md#principled-implementation The copied texts name the exact moves that were answered, the module's and the project's, so a later move of either asks again.
   * @evidence contracts/common.md#clear-and-simple-design One short file beside the signal carries the answer between processes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed write leaves the signal unanswered, which costs a run and never hides one.
   * @evidence contracts/common.md#meaningful-documentation The summary states who is told, and the comment what a failure costs.
   * @evidence contracts/portability.md#os-neutral-implementation Plain file contents need no native lock or signal.
   * @evidence contracts/performance.md#efficient-algorithms At most three short reads, and one short write when the answer is new.
   * @evidence contracts/performance.md#reuse-equivalent-work An answer that already stands is not written again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One file per signal, removed with it.
   */
  export function acknowledge(file: string, generation = ""): void {
    const token = tokens(file);
    if (token === undefined) return;
    const answer = `${token}${generation}`;
    if (text(`${file}${ACKNOWLEDGED}`) === answer) return;
    try {
      overwrite(`${file}${ACKNOWLEDGED}`, "w", answer);
    } catch {
      // The other processes then ask for one more run than they need.
    }
  }

  /**
   * Whether some process delivered after the signal last moved, and, for a
   * module's, after the project's did.
   *
   * @param generation Accept only a delivery from this generation. A worker
   *   that registers one asks so, because another worker of the pool may have
   *   run the module from the same generation already.
   * @evidence contracts/common.md#principled-implementation Equal texts show an answer to the last move; no times of two files are compared.
   * @evidence contracts/common.md#clear-and-simple-design One comparison of two short texts.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing or unreadable file is no answer.
   * @evidence contracts/common.md#meaningful-documentation The summary states what a true answer means.
   * @evidence contracts/portability.md#os-neutral-implementation File contents read alike on every system.
   * @evidence contracts/performance.md#efficient-algorithms At most three short reads.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Another process may answer at any time, so each question reads anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function acknowledged(file: string, generation?: string): boolean {
    const token = tokens(file);
    const answer = text(`${file}${ACKNOWLEDGED}`);
    return (
      token !== undefined &&
      answer !== undefined &&
      (generation === undefined
        ? answer.startsWith(token)
        : answer === `${token}${generation}`)
    );
  }

  /**
   * Remove every signal of a record whose project is gone.
   *
   * @throws When the directory cannot be listed or a file cannot be removed.
   * @evidence contracts/common.md#principled-implementation The record's name prefixes all its signals and their answers, and only those are removed.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the record's directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed removal reaches the caller, which keeps the record for the next proof.
   * @evidence contracts/common.md#meaningful-documentation The summary states when a record's signals go, and the tag how it fails.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths and a removal that accepts a file already gone.
   * @evidence contracts/performance.md#efficient-algorithms One listing and one removal per signal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A project is removed once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing of the project stays beside its record.
   */
  export function remove(record: string): void {
    const directory = path.dirname(record);
    const prefix = `${path.basename(stem(record))}.`;
    for (const name of fs.readdirSync(directory))
      if (
        name.startsWith(prefix) &&
        (name.endsWith(SUFFIX) || name.endsWith(ACKNOWLEDGED))
      )
        fs.rmSync(path.join(directory, name), { force: true });
  }

  /**
   * The record a project signal belongs to, or `undefined` for other names.
   *
   * @evidence contracts/common.md#principled-implementation It inverts {@link ofProject}; a module's signal has one more part in its name and is told by it.
   * @evidence contracts/common.md#clear-and-simple-design One look at the file name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every name of another form yields nothing instead of a guessed record.
   * @evidence contracts/common.md#meaningful-documentation The summary states both answers.
   * @evidence contracts/portability.md#os-neutral-implementation The native path module splits and joins the path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One short name is read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each listed name is asked about once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function recordOf(file: string): string | undefined {
    const name = path.basename(file);
    return name.endsWith(SUFFIX) && !name.slice(0, -SUFFIX.length).includes(".")
      ? path.join(path.dirname(file), `${name.slice(0, -SUFFIX.length)}.json`)
      : undefined;
  }
}

const SUFFIX = ".signal";
const ACKNOWLEDGED = ".ack";

/** The length of the random text every signal starts with, a UUID. */
const TOKEN_LENGTH = 36;

/** How long before the process a new signal is dated. */
const AGE_MS = 10_000;

/** How long before the build a signal moved for it is dated. */
const BEFORE_BUILD_MS = 20;

/** The start of the build that signals are moved for, while they are. */
let started: number | undefined;

/** Keeps the dates of files created twice in one process apart. */
let created = 0;

function lookAt(file: string): fs.Stats | undefined {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function stem(record: string): string {
  return record.endsWith(".json") ? record.slice(0, -".json".length) : record;
}

/** A small file's text, or `undefined` when it cannot be read. */
function text(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The random text of a signal, followed by the project's for a module's signal,
 * since a move of either runs the module. `undefined` if one cannot be read.
 */
function tokens(file: string): string | undefined {
  const own = text(file)?.slice(0, TOKEN_LENGTH);
  const project = file.replace(/\.[0-9a-f]{32}(?=\.signal$)/, "");
  if (own === undefined || project === file) return own;
  const shared = text(project)?.slice(0, TOKEN_LENGTH);
  return shared === undefined ? undefined : `${own}${shared}`;
}

/** Replace the first bytes in place, which keeps the watched file's identity. */
function overwrite(file: string, flags: "r+" | "w", token: string): void {
  const handle = fs.openSync(file, flags);
  try {
    if (fs.writeSync(handle, token, 0, "utf8") !== token.length)
      throw new Error(`@ttsc/unplugin: incomplete project signal: ${file}`);
  } finally {
    fs.closeSync(handle);
  }
}
