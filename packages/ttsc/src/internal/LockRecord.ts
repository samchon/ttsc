import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { HeldTerminationSignals } from "../system/process/HeldTerminationSignals";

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
 * @evidence contracts/common.md#clear-and-simple-design The plugin and the dependency lock use the same two record names, so one namespace answers for both.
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
  export function generation(directory: string): string | null {
    let descriptor: number;
    try {
      descriptor = fs.openSync(path.join(directory, "generation"), "r");
    } catch {
      return null;
    }
    try {
      const text = fs.readFileSync(descriptor, "utf8");
      if (EMPTIED.test(text)) {
        const { ino, mtimeNs } = fs.fstatSync(descriptor, { bigint: true });
        return crypto
          .createHash("sha256")
          .update(`${ino}:${mtimeNs}`)
          .digest("hex")
          .slice(0, 32);
      }
      const id = text.trim();
      return /^[0-9a-f]{32}$/.test(id) ? id : null;
    } catch {
      return null;
    } finally {
      fs.closeSync(descriptor);
    }
  }

  /**
   * Confirm the current generation before retiring a lock (#3387, #3468). A
   * read can straddle a replacement. Retry immediately, then allow the plugin
   * lock's contention window. Return null only for a missing directory.
   *
   * @evidence contracts/common.md#principled-implementation Only a missing path or a usable id settles the question. Persistent uncertainty throws before any rename.
   * @evidence contracts/common.md#clear-and-simple-design Both lock protocols use the same confirmation and choose their own diagnostic label.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Time alone never authorizes a rename.
   * @evidence contracts/common.md#meaningful-documentation The summary distinguishes disappearance from a read failure.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports missing paths and missing ancestors. The shared wait yields held termination signals.
   * @evidence contracts/performance.md#efficient-algorithms A readable id costs one read. The existing inspection policy permits twenty more reads, the first immediate and the rest five milliseconds apart.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each read concerns a replaceable directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each read closes its descriptor. Only contention allocates a wait cell and the call retains nothing.
   */
  export function current(
    directory: string,
    kind: "plugin" | "dependency",
    look: (directory: string) => string | null = generation,
  ): string | null {
    let cell: Int32Array | undefined;
    for (let attempt = 0; ; ++attempt) {
      const id = look(directory);
      if (id !== null) return id;
      try {
        fs.statSync(directory);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return null;
      }
      if (attempt === UNREADABLE_LOOKS)
        throw new Error(
          `ttsc ${kind} build lock has no valid generation: ${directory}`,
        );
      if (attempt !== 0) {
        cell ??= new Int32Array(new SharedArrayBuffer(4));
        HeldTerminationSignals.wait(cell, 0, 0, 5);
      }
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
  export function lost(directory: string): boolean {
    return ["generation", "owner.json"].some((name) =>
      emptied(path.join(directory, name)),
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
  export function emptied(file: string): boolean {
    try {
      return EMPTIED.test(fs.readFileSync(file, "utf8"));
    } catch {
      return false;
    }
  }
}

const EMPTIED = /^\0*$/;

/** The plugin lock's inspection budget also applies at release (#3387). */
const UNREADABLE_LOOKS = 20;
