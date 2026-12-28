import fs from "node:fs";
import path from "node:path";

import { isNetworkFolder } from "../../../internal/pathIdentity/keepDrive";
import { PluginContentIdentities } from "../../../plugin/internal/source/PluginContentIdentities";

/**
 * When entries changed, by the clock of this computer.
 *
 * The server of a network drive writes the times of its files, and its clock
 * can be behind. A file written after a build began then looks older than the
 * build (samchon/ttsc#3824).
 *
 * A file that ttsc writes on the drive gets the server's time, which tells how
 * far that clock is behind. An entry that changed within the last day gets its
 * time plus this difference. What stood before a build therefore starts no
 * second one (samchon/ttsc#4009).
 *
 * Where the clock cannot be asked, such an entry gets the moment at which its
 * present time was first seen. The change cannot have come later, so a read
 * that began after that moment has read the entry as it is. The entry then
 * counts as changed just now when it is seen for the first time. That can cost
 * one more listing or build after the watch opened. It cannot hide a change.
 *
 * An older entry gets its time plus a day, and no clock is asked for it. A
 * clock that shows the right date in the wrong time zone stays within that day.
 * WARNING: a server that is further behind still hides a change, and so can one
 * whose clock is set while a build runs.
 *
 * A local disk uses the clock of this computer, so its times stay.
 *
 * @evidence contracts/common.md#principled-implementation Every answer is a moment at or after the change, so a caller never takes an unread change for a read one while the two clocks differ by less than a day.
 * @evidence contracts/common.md#clear-and-simple-design The callers keep one comparison for every drive (`changedBeforeRead`) and ask here for its first operand.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The difference between two clocks comes from a file written for it. The newest time on a drive need not be the time of its server and is not taken for it.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cause, each substituted moment, why it is safe, what it costs and the clocks it does not cover.
 * @evidence contracts/portability.md#os-neutral-implementation The caller tells which directories another computer serves, and native device numbers match an entry with the clock. No system name is asked here.
 * @evidence contracts/performance.md#efficient-algorithms At most two map lookups for an entry seen before, one question for a drive, and a walk to the root only while a link of a local disk leads to a server. A new time within the day costs one stat more.
 * @evidence contracts/performance.md#reuse-equivalent-work The answer for a drive serves every entry on it, one reading of the clock serves a minute, and the answer an opened watch received is kept instead of being asked again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One small record for each entry of a network drive that had changed within a day when it was looked at, and one device for each of their directories. A local disk needs none. The watch that owns the object releases them.
 */
export class LocalEntryTimes {
  /** The device of each directory asked about, or none it cannot tell. */
  private readonly devices = new Map<string, bigint | undefined>();
  private readonly drives = new Map<string, boolean>();
  /** Directories of a local disk that lead to a server. */
  private readonly linked = new Set<string>();
  /** How far each device's clock was behind at the last reading. */
  private reading:
    | { at: number; behind: ReadonlyMap<bigint, number> }
    | undefined;
  private readonly seen = new Map<string, Sight>();

  /**
   * @param network Whether another computer serves a directory.
   * @param now The clock of this computer in epoch milliseconds.
   * @param clock Asks the servers for their time, in epoch nanoseconds by
   *   device. No server by default.
   */
  public constructor(
    private readonly network: (directory: string) => boolean,
    private readonly now: () => number = Date.now,
    private readonly clock: () => ReadonlyMap<bigint, bigint> = () => new Map(),
  ) {}

  /**
   * The times of what one project reads, by the system's own answers.
   *
   * @param project The project's directory.
   * @evidence contracts/common.md#principled-implementation Both facts about a drive come from the system, and none is assumed from a path.
   * @evidence contracts/common.md#clear-and-simple-design One call joins the two questions for a caller without a backend of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A drive that takes no file keeps the rule without a clock.
   * @evidence contracts/common.md#meaningful-documentation The summary and the parameter state what is joined.
   * @evidence contracts/portability.md#os-neutral-implementation The two questions it passes on own every native difference.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Nothing is asked before the first entry of a drive.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each object keeps its own reading of a clock.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the object.
   */
  public static ofProject(project: string): LocalEntryTimes {
    return new LocalEntryTimes(isNetworkFolder, Date.now, () =>
      LocalEntryTimes.readClock(project),
    );
  }

  /**
   * Ask the server that holds a project for its time. This writes and removes a
   * file in ttsc's own folder of the nearest installation, and creates that
   * folder when it is missing.
   *
   * @param project The project's directory.
   * @returns The time by device, or nothing when the drive takes no file.
   * @evidence contracts/common.md#principled-implementation Only the server's own stamp of a new file tells its clock.
   * @evidence contracts/common.md#clear-and-simple-design The identity store owns the file and its folder; this call names the one drive that matters here.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without an installation nothing is created in the project.
   * @evidence contracts/common.md#meaningful-documentation The prose states what is written and where.
   * @evidence contracts/portability.md#os-neutral-implementation The store matches the project and its folder by native device.
   * @evidence contracts/performance.md#efficient-algorithms One small file, without the temporary directories a content proof needs as well.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call reads the clock anew; the object decides how long a reading serves.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The store removes the file at once.
   */
  public static readClock(project: string): ReadonlyMap<bigint, bigint> {
    return PluginContentIdentities.temporaryReference(project, new Map(), [])
      .references;
  }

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
   * @returns `time` for a local disk. Otherwise `time` by this clock where the
   *   server's clock is known, and never later than the moment at which `time`
   *   was first seen for this entry. After a day it is `time` and that day.
   * @evidence contracts/common.md#principled-implementation Another time of the entry is a new change, and the same time is the state that was seen before.
   * @evidence contracts/common.md#clear-and-simple-design The result has the unit and the meaning of the argument.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An entry without a time gets none.
   * @evidence contracts/common.md#meaningful-documentation The parameters and each result are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Times are numbers of the caller, whatever system told them.
   * @evidence contracts/performance.md#efficient-algorithms One lookup for a time seen before. A new one within the day adds one stat, one for a new directory and at most one reading of a clock.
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
    const now = this.now();
    if (time + CLOCK_GAP_MS <= now) return time + CLOCK_GAP_MS;
    const behind = this.behindOf(location);
    const at =
      behind === undefined
        ? now
        : Math.min(
            now,
            // A drive that stamps whole seconds can have cut up to two of them.
            time + behind + (time % 1_000 === 0 ? COARSE_TIME_MS : 0),
          );
    this.seen.set(location, {
      at,
      other: last && { at: last.at, time: last.time },
      time,
    });
    return at;
  }

  /**
   * How far the clock that dated an entry is behind this one, or undefined when
   * it cannot be asked. The answer of a server arrives after it read its clock,
   * so the difference is too small by less than the millisecond that this clock
   * cuts off.
   *
   * One drive can show folders of several servers, and a link can lead to
   * another one. The device of the folder and of what the entry leads to tell
   * them apart.
   */
  private behindOf(location: string): number | undefined {
    const directory = path.dirname(location);
    if (!this.devices.has(directory))
      this.devices.set(directory, deviceOf(directory));
    const device = this.devices.get(directory);
    if (device === undefined || (deviceOf(location) ?? device) !== device)
      return undefined;
    const age = this.now() - (this.reading?.at ?? 0);
    if (this.reading === undefined || age < 0 || age >= CLOCK_READING_MS) {
      const times = this.clock();
      const at = this.now();
      const behind = new Map<bigint, number>();
      for (const [server, time] of times)
        behind.set(server, at - Number(time / 1_000n) / 1_000);
      this.reading = { at, behind };
    }
    return this.reading.behind.get(device);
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

/** How long one reading of a clock serves, since a clock can be set. */
const CLOCK_READING_MS = 60_000;

/** The coarsest time a supported filesystem records (FAT). */
const COARSE_TIME_MS = 2_000;

/** The device of what a path leads to, or undefined when it cannot be read. */
function deviceOf(location: string): bigint | undefined {
  try {
    return fs.statSync(location, { bigint: true }).dev;
  } catch {
    return undefined;
  }
}
