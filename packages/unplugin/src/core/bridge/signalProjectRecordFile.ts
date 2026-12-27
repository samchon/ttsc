import fs from "node:fs";
import path from "node:path";

import { prepareProjectRecordDirectory } from "./prepareProjectRecordDirectory";
import { privateProjectRecordAvailable } from "./privateProjectRecordAvailable";
import { projectSignals } from "./projectSignals";
import { readProjectRecordFile } from "./readProjectRecordFile";
import { writeProjectRecordFile } from "./writeProjectRecordFile";

/** A process-local bare marker, wrapping before integer precision is lost. */
let bare = 0;

/**
 * Move a project record's bytes without a generation to write them from: a
 * watching session's bridge heard a change to an input the record names, and
 * the host is asked to deliver the project's modules again. Accepted deliveries
 * then write the record of the generation that read the change.
 *
 * The record's finite `signal` advances, wrapping to zero if adding one cannot
 * produce a distinct finite number. The writer's key order ends every record
 * with that number, so only the end of the file is read and written, whatever
 * the number of inputs before it (samchon/ttsc#2333). The file is decoded whole
 * when its end cannot be read as a record's, and a record that cannot be read
 * back is written as a bare signal, which a host comparing bytes can observe as
 * well. The next generation's delivery replaces it whole, and until then a
 * build start moves it again, since no proof can run over it
 * (`refreshProjectRecordFiles`). A readable record advances the signal this
 * process read; a bare signal includes this process's id and local sequence.
 * Concurrent writers do not share an atomic counter, so this operation does not
 * promise globally unique bytes for every attempted signal.
 *
 * A signal does not prove the evidence before the number. Damage there still
 * reads as no record, and a build start moves such a record like a bare one.
 *
 * A bare signal only ever replaces a file that is there. A record is gone when
 * its project is (`refreshProjectRecordFiles`), and writing one here would
 * bring a project's file back for a project that has none. Startup can require
 * an invalidation before the host restores cached output. A watching bridge's
 * later signals remain retryable.
 *
 * The project's signal file moves with it (`projectSignals`), first, because
 * that is the file the module hosts depend on. Once it moved, the record says
 * that all modules were told (`TtscProjectRecord.told`). Where something else
 * than a file holds the signal's place, hosts depend on the record instead
 * (`registerProjectRecord`), so the record moves although the signal cannot.
 * Private storage refuses such a place, and then nothing moves.
 *
 * @returns Whether either file moved, which a host that does not watch them is
 *   then told (`openHostWatchBridge`).
 * @throws When startup requires a signal and a file a host may depend on, the
 *   record or an existing signal file, does not move.
 * @evidence contracts/common.md#principled-implementation Each file is moved whether or not the other could be, since some host depends on either. A readable record preserves its project proof while choosing a distinct finite signal even beyond safe-integer precision; an unreadable existing file receives a bare marker without creating a deleted project's file.
 * @evidence contracts/common.md#clear-and-simple-design The operation advances the number where the writer always puts it, uses the shared reader and writer for a file whose end it cannot read, and a bounded in-place write for an undecodable one.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed write cannot claim invalidation success, and process-local sequencing is not presented as an atomic cross-process counter. An end that does not parse as the record's last members takes the full decode.
 * @evidence contracts/common.md#meaningful-documentation The prose distinguishes readable and bare signals, existing-file ownership, what a signal leaves unproven, and the concurrency limit of its content changes.
 * @evidence contracts/portability.md#os-neutral-implementation Both in-place branches open a native existing record with r+ and size their writes in UTF-8 bytes; the full branch uses the shared native writer. Write and sharing failures leave invalidation unavailable, and concurrent readable writes are not atomic with project removal.
 * @evidence contracts/performance.md#efficient-algorithms A signal reads at most TAIL_BYTES and writes the bytes from the number on, independent of the input and membership populations. Only a file whose end is unreadable pays the full decode, sorting and serialization.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call requests a new invalidation effect, so equal return values would not permit suppressing the write as shared work.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each descriptor has a finally close attempt after a failed read, write or truncate; the process marker occupies one scalar. Buffers and decoded records are call-owned, and persisted record removal belongs to project refresh.
 */
export function signalProjectRecordFile(
  file: string,
  privateStorage = false,
  required = false,
): boolean {
  let told = false;
  let recorded = false;
  // The first refusal that leaves a host behind.
  let refusal: { cause: unknown } | undefined;
  try {
    if (privateStorage && !privateProjectRecordAvailable(file))
      throw new Error(`unavailable private project record: ${file}`);
    const signal = projectSignals.ofProject(file);
    try {
      told = projectSignals.move(signal, privateStorage);
    } catch (cause) {
      if (privateStorage) throw cause;
      // No host was handed a place that holds no file.
      if (fs.lstatSync(signal, { throwIfNoEntry: false })?.isFile() === true)
        refusal = { cause };
    }
    moveRecord(file, privateStorage, told);
    recorded = true;
  } catch (cause) {
    refusal ??= { cause };
  }
  if (required && refusal !== undefined)
    throw new Error(
      `@ttsc/unplugin: cannot invalidate project record before cache restoration: ${file}`,
      refusal,
    );
  // A record that cannot be written signals nothing. The host's next pass
  // still re-proves the generation against the filesystem.
  return told || recorded;
}

/** Move the record's own bytes, and mark it if its modules were `told`. */
function moveRecord(
  file: string,
  privateStorage: boolean,
  told: boolean,
): void {
  if (advanceInPlace(file, privateStorage, told)) return;
  const record = readProjectRecordFile(file);
  if (record === undefined) {
    bare = bare < Number.MAX_SAFE_INTEGER ? bare + 1 : 0;
    const text = `${process.pid}:${bare}`;
    // `r+` and not a write that creates: a file that is gone stays gone,
    // whichever process removed it between the read above and here.
    const handle = fs.openSync(file, "r+");
    try {
      fs.writeSync(handle, text, 0, "utf8");
      fs.ftruncateSync(handle, Buffer.byteLength(text));
    } finally {
      fs.closeSync(handle);
    }
    return;
  }
  writeProjectRecordFile(file, {
    ...record,
    ...(privateStorage ? { privateStorage: true as const } : {}),
    signal: following(record.signal),
    ...(told ? { told: true as const } : {}),
  });
}

/**
 * The most bytes read from the end of a record: the number and the members the
 * writer sorts after it, one path and two flags. A longer path takes the full
 * decode.
 */
const TAIL_BYTES = 16_384;

/**
 * What precedes the number. Inside a JSON string its quotes would be escaped,
 * so the bytes only ever match a member.
 */
const SIGNAL_MEMBER = ',"signal":';

/** The mark of a record in private storage, a member sorted before the number. */
const PRIVATE_MEMBER = ',"privateStorage":true,';

/** The mark of a record whose modules were all told, right after the number. */
const TOLD_MEMBER = ',"told":true';

/**
 * Advance the signal in the record's last bytes, and mark the record if its
 * modules were `told`. Answers false, having written nothing, for a file that
 * does not end as the writer ends a record or that lacks the private mark its
 * storage requires.
 */
function advanceInPlace(
  file: string,
  privateStorage: boolean,
  told: boolean,
): boolean {
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true)
    return false;
  // The managed directory components are checked as the full writer does.
  const target = path.join(
    prepareProjectRecordDirectory(path.dirname(file), privateStorage),
    path.basename(file),
  );
  const handle = fs.openSync(target, "r+");
  try {
    const size = fs.fstatSync(handle).size;
    const window = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const start = size - window.length;
    if (fs.readSync(handle, window, 0, window.length, start) !== window.length)
      return false;
    const at = window.lastIndexOf(SIGNAL_MEMBER);
    if (at === -1) return false;
    if (privateStorage && window.lastIndexOf(PRIVATE_MEMBER, at) === -1)
      return false;
    // The members from the number on close the record's own object, or the
    // text below has a brace too many and does not parse.
    const tail = window.toString("utf8", at + 1);
    let members: { signal?: unknown; tsconfig?: unknown };
    try {
      members = JSON.parse(`{${tail}`);
    } catch {
      return false;
    }
    if (
      typeof members.signal !== "number" ||
      !Number.isFinite(members.signal) ||
      typeof members.tsconfig !== "string"
    )
      return false;
    const number = SIGNAL_MEMBER.length - 1;
    const rest = tail.slice(tail.indexOf(",", number));
    const mark = told && !rest.startsWith(TOLD_MEMBER) ? TOLD_MEMBER : "";
    const bytes = Buffer.from(`${following(members.signal)}${mark}${rest}`);
    const offset = start + at + SIGNAL_MEMBER.length;
    if (fs.writeSync(handle, bytes, 0, bytes.length, offset) !== bytes.length)
      throw new Error(`incomplete project record signal: ${file}`);
    if (offset + bytes.length < size)
      fs.ftruncateSync(handle, offset + bytes.length);
    return true;
  } finally {
    fs.closeSync(handle);
  }
}

/** The next distinct finite signal, or zero when adding one yields none. */
function following(signal: number): number {
  const next = signal + 1;
  return Number.isFinite(next) && next !== signal ? next : 0;
}
