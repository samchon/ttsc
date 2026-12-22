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
 * A new file is dated before the process started. A host distrusts a
 * dependency written after its build began: webpack would neither keep the
 * module in its cache nor finish without a second build.
 *
 * Worker processes of one host each hear a change, while only one of them runs
 * the module. The one that ran it leaves the text it answered in
 * `<signal>.ack`, and the others stop asking.
 *
 * @evidence contracts/common.md#principled-implementation A dependency file moves only when its modules must run, and delivery never writes one that exists.
 * @evidence contracts/common.md#clear-and-simple-design One owner names, creates, moves, lists and removes the files; which of them to move is the bridge's decision.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A link or directory in place of a signal is refused, and a failed write is reported to the caller instead of counted as a move.
 * @evidence contracts/common.md#meaningful-documentation The prose gives the reason for separate files, their content, their date and the acknowledgement.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths, exclusive creation and in-place writes behave alike on Windows and POSIX. Module spellings are hashed as the host gave them, without a case policy.
 * @evidence contracts/performance.md#efficient-algorithms A move writes 36 bytes. Listing reads one directory, and each short file once per session.
 * @evidence contracts/performance.md#reuse-equivalent-work A delivery that finds its files pays one metadata read for each, and a listing reads only the files its caller has not seen.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Every descriptor closes in a finally block. One signal remains per delivered module that still exists; listing drops the others, and removal follows the record.
 */
export namespace projectSignals {
  /** The file that runs every module of the record's project. */
  export function ofProject(record: string): string {
    return `${stem(record)}${SUFFIX}`;
  }

  /** The file that runs one module, named by the spelling its host uses. */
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
   * @throws When it cannot be created, or its path holds something else.
   */
  export function ensure(
    file: string,
    module: string,
    privateStorage = false,
  ): void {
    const target = path.join(
      prepareProjectRecordDirectory(path.dirname(file), privateStorage),
      path.basename(file),
    );
    const present = fs.lstatSync(target, { throwIfNoEntry: false });
    if (present?.isFile() === true) return;
    if (present !== undefined)
      throw new Error(`@ttsc/unplugin: unsafe project signal file: ${target}`);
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
    return true;
  }

  /**
   * Add the module signals beside a record that `known` lacks, each with the
   * module it runs. One whose module no longer exists is removed instead. One
   * that cannot be read is added without a module.
   */
  export function list(
    record: string,
    known: Map<string, string | undefined>,
  ): void {
    const directory = path.dirname(record);
    const prefix = `${path.basename(stem(record))}.`;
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
      const module = text(file)?.slice(TOKEN_LENGTH + 1);
      if (module === undefined || module.length === 0)
        known.set(file, undefined);
      else if (fs.existsSync(module)) known.set(file, module);
      else for (const stale of [file, `${file}${ACKNOWLEDGED}`]) discard(stale);
    }
  }

  /** Tell the host's other processes that a delivery answered this signal. */
  export function acknowledge(file: string): void {
    const token = text(file)?.slice(0, TOKEN_LENGTH);
    if (token === undefined || text(`${file}${ACKNOWLEDGED}`) === token) return;
    try {
      overwrite(`${file}${ACKNOWLEDGED}`, "w", token);
    } catch {
      // The other processes then ask for one more run than they need.
    }
  }

  /** Whether some process delivered after the signal last moved. */
  export function acknowledged(file: string): boolean {
    const token = text(file)?.slice(0, TOKEN_LENGTH);
    return token !== undefined && text(`${file}${ACKNOWLEDGED}`) === token;
  }

  /** Remove every signal of a record whose project is gone. */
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

  /** The record a project signal belongs to, or `undefined` for other names. */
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

/** Keeps the dates of files created twice in one process apart. */
let created = 0;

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

function discard(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Held by another process; the next listing removes it.
  }
}
