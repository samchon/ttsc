import path from "node:path";

/**
 * When entries changed, by the clock of this computer.
 *
 * The server of a network drive writes the times of its files, and its clock can
 * be behind. A file written after a build began then looks older than the build
 * (samchon/ttsc#3824). Here an entry that changed within the last day gets the
 * moment at which its present time was first seen. The change cannot have come
 * later, so a read that began after that moment has read the entry as it is.
 *
 * Such an entry therefore counts as changed just now when it is seen for the
 * first time. That can cost one more listing or build after the watch opened. It
 * cannot hide a change.
 *
 * An older entry gets its time plus a day. A clock that shows the right date in
 * the wrong time zone stays within that day. WARNING: a server that is further
 * behind still hides a change.
 *
 * A local disk uses the clock of this computer, so its times stay.
 *
 * @evidence contracts/common.md#principled-implementation Both answers are moments at or after the change, so a caller never takes an unread change for a read one while the two clocks differ by less than a day.
 * @evidence contracts/common.md#clear-and-simple-design The callers keep one comparison for every drive (`changedBeforeRead`) and ask here for its first operand.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The difference between two clocks is not measured, since the newest time on a drive need not be the time of its server.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cause, both substituted moments, why they are safe, what they cost and the clock they do not cover.
 * @evidence contracts/portability.md#os-neutral-implementation The caller tells which directories another computer serves. No system name is asked here.
 * @evidence contracts/performance.md#efficient-algorithms At most two map lookups for an entry, one question for a drive, and a walk to the root only while a link of a local disk leads to a server.
 * @evidence contracts/performance.md#reuse-equivalent-work The answer for a drive serves every entry on it, and the answer an opened watch received is kept instead of being asked again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One small record for each entry of a network drive that had changed within a day when it was looked at, and none for a local disk. The watch that owns the object releases them.
 */
export class LocalEntryTimes {
  private readonly drives = new Map<string, boolean>();
  /** Directories of a local disk that lead to a server. */
  private readonly linked = new Set<string>();
  private readonly seen = new Map<string, Sight>();

  /**
   * @param network Whether another computer serves a directory.
   * @param now The clock of this computer in epoch milliseconds.
   */
  public constructor(
    private readonly network: (directory: string) => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Take from the caller that another computer serves a directory. A link can
   * lead there from a local disk, whose root does not tell it.
   *
   * @param directory An absolute path the caller asked the system about.
   * @evidence contracts/common.md#principled-implementation The fact comes from the system's answer for this very directory.
   * @evidence contracts/common.md#clear-and-simple-design One effect with nothing to report back.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No name or place of a link is assumed.
   * @evidence contracts/common.md#meaningful-documentation The summary says why the root of a drive is not enough.
   * @evidence contracts/portability.md#os-neutral-implementation The path keeps the caller's native spelling.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and at most one insertion.
   * @evidence contracts/performance.md#reuse-equivalent-work A directory of a drive that is known to be served is not kept again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One path for each watched directory behind such a link.
   */
  public serves(directory: string): void {
    if (!this.isServedDrive(directory)) this.linked.add(directory);
  }

  /**
   * The latest moment at which an entry can have changed, by the clock of this
   * computer.
   *
   * @param location The absolute path of the entry.
   * @param time Its time as its drive tells it, or undefined when it has none.
   * @returns `time` for a local disk. Otherwise the moment at which `time` was
   *   first seen for this entry, or `time` and a day when that is over.
   * @evidence contracts/common.md#principled-implementation Another time of the entry is a new change, and the same time is the state that was seen before.
   * @evidence contracts/common.md#clear-and-simple-design The result has the unit and the meaning of the argument.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An entry without a time gets none.
   * @evidence contracts/common.md#meaningful-documentation The parameters and each result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Times are numbers of the caller, whatever system told them.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and at most one insertion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The remembered moment is the answer itself.
   * @evidence contracts/performance.md#bound-retention-and-release-resources An entry keeps its last two times, which are those of a link and of what it leads to.
   */
  public changedAt(
    location: string,
    time: number | undefined,
  ): number | undefined {
    if (time === undefined || !this.isServed(location)) return time;
    const last = this.seen.get(location);
    if (last?.time === time) return last.at;
    if (last?.other?.time === time) return last.other.at;
    const at = this.now();
    if (time + CLOCK_GAP_MS <= at) return time + CLOCK_GAP_MS;
    this.seen.set(location, {
      at,
      other: last && { at: last.at, time: last.time },
      time,
    });
    return at;
  }

  /** Whether another computer serves a location. */
  private isServed(location: string): boolean {
    if (this.isServedDrive(location)) return true;
    if (this.linked.size === 0) return false;
    for (let step = location; ; step = path.dirname(step)) {
      if (this.linked.has(step)) return true;
      if (path.dirname(step) === step) return false;
    }
  }

  /** What the system answers for the root of a location, asked once. */
  private isServedDrive(location: string): boolean {
    const drive = path.parse(location).root;
    let answer = this.drives.get(drive);
    if (answer === undefined)
      this.drives.set(drive, (answer = this.network(drive)));
    return answer;
  }
}

/** A time of an entry and when it was first seen, and the time before it. */
type Sight = {
  at: number;
  other: { at: number; time: number } | undefined;
  time: number;
};

/** How far the clock of a server may be behind. */
const CLOCK_GAP_MS = 24 * 60 * 60 * 1_000;
