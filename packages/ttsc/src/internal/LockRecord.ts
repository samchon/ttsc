import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { LockFiles } from "../system/lock/LockFiles";
import { HeldTerminationSignals } from "../system/process/HeldTerminationSignals";
import { ProcessIdentity } from "../system/process/ProcessIdentity";

/**
 * The records a lock generation, an observer or a reader keeps in its
 * directory, as a machine crash can leave them.
 *
 * Every record is written completely into a private directory, and a rename
 * then publishes that directory. After a power loss the filesystem may keep the
 * rename and lose the contents written just before it: the file is empty or
 * holds only NUL bytes. No running process can publish such a record. It
 * therefore proves that the machine of its writer crashed, and that the writer
 * ended with it. A missing, unreadable or otherwise malformed record proves
 * nothing.
 *
 * @evidence contracts/common.md#principled-implementation Publication follows a complete write, so lost contents can only come from a crash between the write and its flush, which also ended the writer.
 * @evidence contracts/common.md#clear-and-simple-design Every directory lock and every reader of a plugin binary uses the same two record names, so one namespace answers for all.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only lost contents count; every other unusable record keeps its owner.
 * @evidence contracts/common.md#meaningful-documentation The prose states how the contents are lost and why that is proof.
 * @evidence contracts/portability.md#os-neutral-implementation Both ways in which native filesystems present unwritten contents are recognized, without asking for the platform.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record's directory can change hands, so each decision reads it anew.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The operations hold a descriptor only while they read.
 */
export namespace LockRecord {
  /**
   * The generation id recorded in `directory`, or `null` when it is missing,
   * unreadable or malformed.
   *
   * A generation whose id was lost is named by the identity and the write time
   * of its file. A rename changes neither, so every observer gives it the same
   * name, and it has the same one in its tombstone.
   *
   * @evidence contracts/common.md#principled-implementation The file's inode and write time identify the emptied record as exactly as its random id did, so the tombstone named after them still refuses a second retirement.
   * @evidence contracts/common.md#clear-and-simple-design The substitute has the usual spelling, so the callers' fencing needs no second path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Contents and identity come from one descriptor, so a successor's file never lends its identity to a lost record.
   * @evidence contracts/common.md#meaningful-documentation The prose states the null cases and why the substitute is stable.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports file identity and nanosecond write time on every platform, and trimming removes either line ending.
   * @evidence contracts/performance.md#efficient-algorithms One small read; only a lost record adds one stat and one hash.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A generation directory can move between calls, so an earlier read cannot answer a later one.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor is closed before the function returns.
   */
  export function generation(
    directory: string,
    files: LockFiles = fs,
  ): string | null {
    let descriptor: number;
    try {
      descriptor = files.openSync(path.join(directory, GENERATION), "r");
    } catch {
      return null;
    }
    try {
      const text = files.readFileSync(descriptor, "utf8");
      if (EMPTIED.test(text)) {
        const { ino, mtimeNs } = files.fstatSync(descriptor, { bigint: true });
        return crypto
          .createHash("sha256")
          .update(`${ino}:${mtimeNs}`)
          .digest("hex")
          .slice(0, 32);
      }
      const id = text.trim();
      return isGeneration(id) ? id : null;
    } catch {
      return null;
    } finally {
      files.closeSync(descriptor);
    }
  }

  /**
   * Whether a value is spelled as the id of a generation: 32 lowercase
   * hexadecimal digits.
   *
   * @evidence contracts/common.md#principled-implementation The id is part of paths, so nothing but the digits a lock writes may pass.
   * @evidence contracts/common.md#clear-and-simple-design One pattern serves the ids of files, of records and of callers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Another value is no id, also when it is close to one.
   * @evidence contracts/common.md#meaningful-documentation The summary states the spelling.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The digits mean the same on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One pattern over at most 33 characters.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The test is cheaper than any memory of it.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function isGeneration(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  }

  /**
   * Confirm the current generation before retiring a lock (#3387, #3468). A
   * read can straddle a replacement. Retry immediately, then for a tenth of a
   * second. Return null only for a missing directory.
   *
   * @param label The kind of lock, for the error.
   * @evidence contracts/common.md#principled-implementation Only a missing path or a usable id settles the question. Persistent uncertainty throws before any rename.
   * @evidence contracts/common.md#clear-and-simple-design Every lock uses the same confirmation and states only its name for the error.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Time alone never authorizes a rename.
   * @evidence contracts/common.md#meaningful-documentation The summary distinguishes disappearance from a read failure.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports missing paths and missing ancestors. The shared wait yields held termination signals.
   * @evidence contracts/performance.md#efficient-algorithms A readable id costs one read. The existing inspection policy permits twenty more reads, the first immediate and the rest five milliseconds apart.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each read concerns a replaceable directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each read closes its descriptor, and the call retains nothing.
   */
  export function current(
    directory: string,
    label: string,
    files: LockFiles = fs,
    look: (directory: string) => string | null = (place) =>
      generation(place, files),
  ): string | null {
    for (let attempt = 0; ; ++attempt) {
      const id = look(directory);
      if (id !== null) return id;
      try {
        files.statSync(directory);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return null;
      }
      if (attempt === UNREADABLE_LOOKS)
        throw new Error(`${label} has no valid generation: ${directory}`);
      if (attempt !== 0) HeldTerminationSignals.sleep(5);
    }
  }

  /**
   * Whether `directory` holds a published record whose contents were lost, so
   * that its writer certainly ended.
   *
   * @evidence contracts/common.md#principled-implementation Either lost record names the same crash, because one rename published both.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves held generations, tombstones, observers and readers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing and unreadable records answer no.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the answer proves.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The shared pattern owns the filesystem difference.
   * @evidence contracts/performance.md#efficient-algorithms At most two small reads; callers ask only after a record failed to name its owner.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The directory can change hands between calls.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The synchronous reads retain nothing.
   */
  export function lost(directory: string, files: LockFiles = fs): boolean {
    return [GENERATION, OWNER].some((name) =>
      emptied(path.join(directory, name), files),
    );
  }

  /**
   * Whether `file` exists without contents, or with NUL bytes only.
   *
   * @evidence contracts/common.md#principled-implementation An unwritten block reads as nothing or as NUL bytes, which no record contains.
   * @evidence contracts/common.md#clear-and-simple-design One test on the whole text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read is not taken for lost contents.
   * @evidence contracts/common.md#meaningful-documentation The summary names both forms.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The bytes mean the same on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One small read, and a scan that ends at the first other byte.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The file can change between calls.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The synchronous read retains nothing.
   */
  export function emptied(file: string, files: LockFiles = fs): boolean {
    try {
      return EMPTIED.test(files.readFileSync(file, "utf8"));
    } catch {
      return false;
    }
  }

  /**
   * What a holder, an observer or a reader wrote about itself. An observer and
   * a reader state their process alone.
   *
   * @evidence contracts/common.md#principled-implementation The process decides who may be asked about an end, and the generation decides which lock the record speaks for.
   * @evidence contracts/common.md#clear-and-simple-design One form serves the three kinds of records, because they differ only in what they leave out.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its meaning and who omits it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The identity owns what depends on the system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds nothing.
   */
  export interface IOwner extends ProcessIdentity.IOwner {
    /** The generation that the holder took. */
    generation?: string;

    /** What the holder writes once its work ended; older holders omit it. */
    completionNonce?: string;

    /** Whether the system frees the holder's file with it (`LockHolder`). */
    held: boolean;

    /** When the holder took the generation, for messages alone. */
    startedAt?: string;
  }

  /**
   * The owner recorded in `directory`, or `null` when no readable record names
   * a process there. That does not prove the process ended.
   *
   * @evidence contracts/common.md#principled-implementation A record without a usable process answers nothing, and a malformed id is left out instead of being compared.
   * @evidence contracts/common.md#clear-and-simple-design One reader serves held generations, tombstones, observers and readers of a binary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every failure is the same `null`, which each caller takes for an owner that may live.
   * @evidence contracts/common.md#meaningful-documentation The summary states what `null` does not prove.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The record is text, and `ProcessIdentity` owns the identity.
   * @evidence contracts/performance.md#efficient-algorithms One small read and one parse.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The directory can change hands between calls.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The synchronous read retains nothing.
   */
  export function owner(
    directory: string,
    files: LockFiles = fs,
  ): IOwner | null {
    try {
      const record = JSON.parse(
        files.readFileSync(path.join(directory, OWNER), "utf8"),
      ) as Record<string, unknown>;
      const identity = ProcessIdentity.read(record);
      if (identity === null) return null;
      return {
        ...identity,
        ...(isGeneration(record.generation)
          ? { generation: record.generation }
          : {}),
        ...(isGeneration(record.completionNonce)
          ? { completionNonce: record.completionNonce }
          : {}),
        held: record.held === true,
        ...(typeof record.startedAt === "string"
          ? { startedAt: record.startedAt }
          : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * Whether the process recorded in `directory` can be given up where its
   * record only protects history or a payload (`ProcessIdentity.expired`).
   *
   * @evidence contracts/common.md#principled-implementation The age of the record's own file decides for a process that nobody here can ask.
   * @evidence contracts/common.md#clear-and-simple-design The place of the record's file is known here, so no caller builds it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The rule itself stays with `ProcessIdentity`.
   * @evidence contracts/common.md#meaningful-documentation The summary states where the answer may be used.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `ProcessIdentity` owns what depends on the system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One question to the shared rule.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A process can end between calls.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function expired(owner: IOwner, directory: string): boolean {
    return ProcessIdentity.expired(owner, path.join(directory, OWNER));
  }

  /**
   * Name an owner for a message.
   *
   * @evidence contracts/common.md#principled-implementation A person finds the process by its id, its host and its start.
   * @evidence contracts/common.md#clear-and-simple-design One text serves every message about a lock.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing start is left out.
   * @evidenceExclude contracts/common.md#meaningful-documentation The summary states the whole purpose.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The text repeats the record.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One short text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One short text.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function describe(owner: IOwner): string {
    const started =
      owner.startedAt === undefined ? "" : ` started at ${owner.startedAt}`;
    return `pid ${owner.pid} on ${owner.hostname}${started}`;
  }
}

/** File inside a generation that holds its id. */
const GENERATION = "generation";

/** File inside a generation, an observer or a reader that names its process. */
const OWNER = "owner.json";

const EMPTIED = /^\0*$/;

/** The plugin lock's inspection budget also applies at release (#3387). */
const UNREADABLE_LOOKS = 20;
