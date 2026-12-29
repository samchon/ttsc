import fs from "node:fs";

import { digestFile } from "../../../internal/digestFile";
import { statMetadataStamp } from "../../../internal/statMetadataStamp";
import { CompilerArgumentsInspection } from "../CompilerArgumentsInspection";

/**
 * The files that decided which compiler a watch selected, each with the state
 * it had just before the selection read it.
 *
 * A warm cycle has to notice a compiler that a package manager replaced
 * (samchon/ttsc#2729), and selecting it again reads and parses manifests and
 * resolves links. While no recorded file moved, the selection would repeat, so
 * the cycle costs one stat per file: the manifests up to the one that declares
 * TypeScript, the places Node looks for the two packages up to where each is
 * installed, and the executable. Their number follows the directories between
 * the project and its installation, never the project's sources.
 *
 * The stamp of the executable can move while the compiler stays the same one. A
 * package manager that links the file into another project moves its change
 * time, and so does the first start of a new executable on Windows. The record
 * therefore keeps the digest of the executable too, and a moved one is read
 * once to tell another compiler from the same (samchon/ttsc#4051).
 *
 * @evidence contracts/common.md#principled-implementation The selection is a function of the recorded files, absent ones included, so their unchanged state proves its result. Behind a moved state the content of the executable decides.
 * @evidence contracts/common.md#clear-and-simple-design The resolver names what it reads and this record stamps and compares it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A moved file proves nothing about the result; the owner selects again. No field leaves the stamp, because each can be the only one that a replacement moves.
 * @evidence contracts/common.md#meaningful-documentation The prose names the files, their number, what a cycle pays and what moves a stamp alone.
 * @evidence contracts/portability.md#os-neutral-implementation A stat follows links and junctions on every host, so a retargeted link shows the other file.
 * @evidence contracts/performance.md#efficient-algorithms One stat per recorded file, ended by the first that moved. The executable is read once for a selection and once behind each moved stamp.
 * @evidence contracts/performance.md#reuse-equivalent-work An unchanged record replaces manifest reads, package lookups and link resolution, and the kept digest replaces a new host.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One record belongs to one selection and is dropped with it; it holds paths, stamps and one digest, no handle.
 */
export class CompilerInputs {
  private readonly stamps = new Map<string, string>();

  /** The digest of the executable in its recorded state (`readContent`). */
  private content: string | undefined;

  /**
   * Start an empty record.
   *
   * @param stamp Answers in place of the filesystem.
   * @param digest Reads the content of the executable.
   */
  public constructor(
    private readonly stamp = CompilerInputs.stamp,
    private readonly digest: typeof digestFile = digestFile,
  ) {}

  /**
   * Record a file the selection is about to read. A file it reads twice keeps
   * the first state, so a change between both reads is not missed.
   *
   * @evidence contracts/common.md#principled-implementation The state precedes the read, so a later one can only differ too early, never too late.
   * @evidence contracts/common.md#clear-and-simple-design One bound function serves as the resolver's observer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent file is recorded like any other, because its return changes the selection.
   * @evidence contracts/common.md#meaningful-documentation The summary states when to call it and which state stays.
   * @evidence contracts/portability.md#os-neutral-implementation The native path is the key as the resolver spelled it.
   * @evidence contracts/performance.md#efficient-algorithms One stat per distinct file.
   * @evidence contracts/performance.md#reuse-equivalent-work A file named again is not asked about again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The record grows only by the paths of one selection.
   */
  public readonly record = (file: string): void => {
    if (!this.stamps.has(file)) this.stamps.set(file, this.stamp(file));
  };

  /**
   * The recorded state of a file, or undefined for one never recorded.
   *
   * @evidence contracts/common.md#principled-implementation Two records are compared by the state each selection saw.
   * @evidence contracts/common.md#clear-and-simple-design One lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unrecorded file has no invented state.
   * @evidence contracts/common.md#meaningful-documentation The summary states the missing case.
   * @evidence contracts/portability.md#os-neutral-implementation The path is compared as the resolver spelled it.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The recorded state is returned without another stat.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A lookup retains nothing.
   */
  public recorded(file: string): string | undefined {
    return this.stamps.get(file);
  }

  /**
   * Read the content of the recorded executable, so a later selection can tell
   * whether it found the same one (`holdsSame`).
   *
   * The compiler can start between its record and this read, so a change time
   * that moved alone does not make its content unknown. An executable that
   * moved in any other way has no known content, because what was selected may
   * be gone. Neither has one that cannot be read. One case passes unseen: other
   * bytes written into the same file between the record and this read, with an
   * equal size and a restored modification time.
   *
   * @param executable The path as the resolver recorded it.
   * @evidence contracts/common.md#principled-implementation Identity, size and modification time are compared with the record behind the read, so the digest belongs to the file that the selection saw.
   * @evidence contracts/common.md#clear-and-simple-design The shared observation of an executable reads it; this method only binds the digest to the record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed or late read leaves the content unknown instead of guessing it.
   * @evidence contracts/common.md#meaningful-documentation The prose states the purpose, when the content stays unknown and the one replacement that passes unseen.
   * @evidence contracts/portability.md#os-neutral-implementation The observation owns native paths and file identities. Windows moves the change time at the first start, and a new link moves it on every system.
   * @evidence contracts/performance.md#efficient-algorithms One sequential read of the executable and one stat behind it, and one more read at most where the file moved during the first.
   * @evidence contracts/performance.md#reuse-equivalent-work The observation keeps the digest of an executable whose metadata has settled, so the sessions of one watch share one read.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One digest is kept with the record.
   */
  public readContent(executable: string): void {
    this.content = undefined;
    const recorded = this.stamps.get(executable);
    if (recorded === undefined) return;
    // The observation refuses a file that moves while it is read, also where
    // only its change time does. The second read then finds it at rest.
    for (let attempt = 0; attempt < 2; attempt++)
      try {
        const [, , digest] = JSON.parse(
          CompilerArgumentsInspection.observeInputFile(
            executable,
            "executable",
            this.digest,
          ),
        ) as [string, string, string];
        if (
          withoutChangeTime(this.stamp(executable)) ===
          withoutChangeTime(recorded)
        )
          this.content = digest;
        return;
      } catch {
        // It is gone, or moved while it was read.
      }
  }

  /**
   * Whether this selection found the executable that a former one holds. An
   * equal state answers without a read. Behind another state the content
   * decides, and this record keeps it for the next question.
   *
   * @param former The record of the selection in use.
   * @param executable The path as the resolver recorded it in both.
   * @evidence contracts/common.md#principled-implementation An equal state names the same file, and an equal digest the same bytes. Nothing else keeps the former selection.
   * @evidence contracts/common.md#clear-and-simple-design The cheap answer comes first, then one comparison of two digests.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown content on either side counts as another executable, also behind an equal size and modification time.
   * @evidence contracts/common.md#meaningful-documentation The summary states what decides and what the record keeps.
   * @evidence contracts/portability.md#os-neutral-implementation The path is compared as the resolver spelled it.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups, and one read of the executable only behind a moved state.
   * @evidence contracts/performance.md#reuse-equivalent-work The former digest is taken over with an equal state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One digest is kept with this record; the former one is not referenced.
   */
  public holdsSame(former: CompilerInputs, executable: string): boolean {
    if (this.recorded(executable) === former.recorded(executable)) {
      this.content = former.content;
      return true;
    }
    if (former.content === undefined) return false;
    this.readContent(executable);
    return this.content === former.content;
  }

  /**
   * Whether every recorded file is as it was.
   *
   * @evidence contracts/common.md#principled-implementation Every file that decided the selection is compared, so none can change it unseen.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the record.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No file is skipped as unlikely to move.
   * @evidence contracts/common.md#meaningful-documentation The class states what an unchanged record proves.
   * @evidence contracts/portability.md#os-neutral-implementation Native stat fields are compared as reported.
   * @evidence contracts/performance.md#efficient-algorithms One stat per file, ended by the first that moved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The present state is the question, so it is read anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
   */
  public unchanged(): boolean {
    for (const [file, recorded] of this.stamps)
      if (this.stamp(file) !== recorded) return false;
    return true;
  }

  /**
   * The state of a file's contents and identity, empty while it is absent.
   *
   * @evidence contracts/common.md#principled-implementation Identity, size and both times move with every replacement and rewrite.
   * @evidence contracts/common.md#clear-and-simple-design One comparable text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The size or the modification time alone never stands for a file.
   * @evidence contracts/common.md#meaningful-documentation The summary states the absent case.
   * @evidence contracts/portability.md#os-neutral-implementation Bigint fields keep Windows file identities exact.
   * @evidence contracts/performance.md#efficient-algorithms One stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The state is read anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
   */
  public static stamp(file: string): string {
    let stat: fs.BigIntStats | undefined;
    try {
      stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    } catch {
      // An unreadable place holds no package for the selection either.
    }
    return stat === undefined ? "" : statMetadataStamp(stat);
  }
}

/** A stamp up to its change time, which is its last field. */
function withoutChangeTime(stamp: string): string {
  return stamp.slice(0, stamp.lastIndexOf(":") + 1);
}
