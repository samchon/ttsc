import fs from "node:fs";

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
 * @evidence contracts/common.md#principled-implementation The selection is a function of the recorded files, absent ones included, so their unchanged state proves its result.
 * @evidence contracts/common.md#clear-and-simple-design The resolver names what it reads and this record stamps and compares it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A moved file proves nothing about the result; the owner selects again.
 * @evidence contracts/common.md#meaningful-documentation The prose names the files, their number and what a cycle pays.
 * @evidence contracts/portability.md#os-neutral-implementation A stat follows links and junctions on every host, so a retargeted link shows the other file.
 * @evidence contracts/performance.md#efficient-algorithms One stat per recorded file, ended by the first that moved.
 * @evidence contracts/performance.md#reuse-equivalent-work An unchanged record replaces manifest reads, package lookups and link resolution.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One record belongs to one selection and is dropped with it; it holds paths and stamps, no handle.
 */
export class CompilerInputs {
  private readonly stamps = new Map<string, string>();

  /**
   * Start an empty record.
   *
   * @param stamp Answers in place of the filesystem.
   */
  public constructor(private readonly stamp = CompilerInputs.stamp) {}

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
    return stat === undefined
      ? ""
      : [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  }
}
