import type { WatchFileSnapshot } from "./WatchFileSnapshot";

/**
 * The files outside the Program that were edited since its last membership.
 *
 * A running build may have read such a file as a new member before the edit, so
 * the build's report asks for each member it adds. The topology is not told
 * when a build starts, and a tool can write files under new names for as long
 * as the watch is idle, so the names are kept only up to a limit
 * (samchon/ttsc#2850). Past it, every file counts as edited. That loses no
 * edit: the report then decides each added member by the time the file changed,
 * or rebuilds when it does not know when the build started.
 *
 * A creation can also send a content event before its build starts. The
 * report supplies the start time later. Only an earlier observation with
 * the same owner and metadata as the new member can rule that event out.
 *
 * @evidence contracts/common.md#principled-implementation An unknown set is answered as the whole set, which can cost a comparison of times or one build but never hides an edit.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the names, the limit and the answer past it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No name is dropped while the answer still claims to know the names.
 * @evidence contracts/common.md#meaningful-documentation The prose states who asks, why the names are limited and what holds past the limit.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are opaque text of the caller; no path is interpreted.
 * @evidence contracts/performance.md#efficient-algorithms Each edit and each question costs one lookup.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The record answers from what it was told and computes nothing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most `limit` keys are kept, and none past it, until the caller replaces the record.
 */
export class EditedOutsideProgram {
  /** Absent once more files were edited than the limit. */
  private keys:
    | Map<string, { at: number; stamp?: WatchFileSnapshot.Stamp }>
    | undefined = new Map();

  /** @param limit How many files are kept by name. */
  public constructor(private readonly limit: number = 1_024) {}

  /** How many names are kept. */
  public get size(): number {
    return this.keys?.size ?? 0;
  }

  /**
   * Record an edit.
   *
   * @param key The topology's key of the file.
   * @param stamp File observed while handling this notification.
   * @evidence contracts/common.md#principled-implementation The names are given up only when one more would pass the limit, and then all at once.
   * @evidence contracts/common.md#clear-and-simple-design One insertion and one comparison.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Giving up the names widens the answer instead of forgetting an edit.
   * @evidence contracts/common.md#meaningful-documentation The class states what holds past the limit.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The key is opaque text.
   * @evidence contracts/performance.md#efficient-algorithms A single map update per notification.
   * @evidence contracts/performance.md#reuse-equivalent-work A repeated edit of one file keeps its one key.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The map never exceeds the limit after a call.
   */
  public add(key: string, stamp?: WatchFileSnapshot.Stamp): void {
    this.keys?.set(key, { at: Date.now(), stamp });
    if (this.size > this.limit) this.keys = undefined;
  }

  /**
   * Whether an edit can have followed this build's first read.
   *
   * @param key The topology's key of the file.
   * @param startedAt Start of the build that admitted the member.
   * @param current Member snapshot acquired while applying its report.
   * @evidence contracts/common.md#principled-implementation Without the names the answer is yes, since the edit cannot be ruled out.
   * @evidence contracts/common.md#clear-and-simple-design An absent key is distinct from a discarded map and an observation without a stamp.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown answer is never given as a no.
   * @evidence contracts/common.md#meaningful-documentation The summary names both cases of a yes.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The key is opaque text.
   * @evidence contracts/performance.md#efficient-algorithms One lookup compares existing stamps without another filesystem read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  public has(
    key: string,
    startedAt?: number,
    current?: WatchFileSnapshot.Stamp,
  ): boolean {
    if (this.keys === undefined) return true;
    const edit = this.keys.get(key);
    if (edit === undefined) return false;
    return (
      startedAt === undefined ||
      edit.at >= startedAt ||
      edit.stamp === undefined ||
      current === undefined ||
      current.fingerprint === "" ||
      edit.stamp.owner !== current.owner ||
      edit.stamp.content !== current.content
    );
  }
}
