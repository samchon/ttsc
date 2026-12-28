import fs from "node:fs";
import path from "node:path";

import type { LocalEntryTimes } from "./LocalEntryTimes";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";

/**
 * What one registration read of the directories it opens watches on
 * (samchon/ttsc#2894).
 *
 * The case probe, the index of links, the walk of the `include` patterns and
 * the watch for nearer packages all ask about the same directories. Each is
 * read once and its entries answer all of them.
 *
 * A reading can be older than the watch: an entry that came in between was
 * announced to nobody. So `settle` compares the directory's time with the start
 * of its reading once the watch is open, and reads again unless the reading saw
 * the directory as it is. From then on every change is announced, so a settled
 * directory also tells what does not stand in it.
 *
 * The entries say what a name is, never where a link leads. The owner drops the
 * readings when its registration is done.
 *
 * @evidence contracts/common.md#principled-implementation Nothing answers for the present before the directory's own time, asked beside the open watch, proves the reading or a second one replaces it.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the entries, when they were read and whether they are settled; its callers only ask.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed reading is thrown to its caller and not kept, and a name the listing can spell otherwise stays unanswered.
 * @evidence contracts/common.md#meaningful-documentation The prose states who shares a reading, why it is compared once more and what it never tells.
 * @evidence contracts/portability.md#os-neutral-implementation Directory times and entry kinds come from Node on every platform; the slack of the comparison follows the time itself.
 * @evidence contracts/performance.md#efficient-algorithms One listing and one `stat` per directory, and a second listing only for one that changed.
 * @evidence contracts/performance.md#reuse-equivalent-work Every question of one registration about a directory's entries is answered by one reading.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The readings live as long as their owner's registration and hold no handle.
 */
export class DirectoryReadings {
  private readonly readings = new Map<string, Reading>();

  /**
   * @param readDirectory Lists one directory; the filesystem's own by default.
   * @param times Gives the time of a directory by the clock its reading began
   *   by; the directory's own time by default.
   */
  public constructor(
    private readonly readDirectory: typeof fs.readdirSync = fs.readdirSync,
    private readonly times?: LocalEntryTimes,
  ) {}

  /** The directories read so far, settled or not. */
  public get directories(): readonly string[] {
    return [...this.readings.keys()];
  }

  /**
   * The entries of a directory, read once. A directory that cannot be read
   * throws, every time it is asked for.
   *
   * @evidence contracts/common.md#principled-implementation The clock is read before the listing, so an entry the listing missed is never older than it.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, then one listing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure leaves nothing behind.
   * @evidence contracts/common.md#meaningful-documentation The summary states the failure.
   * @evidence contracts/portability.md#os-neutral-implementation The caller's native spelling names the directory.
   * @evidence contracts/performance.md#efficient-algorithms A repeated question costs one lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The kept entries answer every later question.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One array per directory.
   */
  public list(directory: string): fs.Dirent[] {
    const known = this.readings.get(directory);
    if (known !== undefined) return known.entries;
    const reading = this.read(directory);
    this.readings.set(directory, reading);
    return reading.entries;
  }

  /**
   * Bring a directory's reading to the present, once its watch is open.
   *
   * @returns Whether other entries stand there than `list` told before. One
   *   that cannot be read any more holds none.
   * @evidence contracts/common.md#principled-implementation A change before the watch opened moves the directory's time to or past the start of the reading, and one after it is announced.
   * @evidence contracts/common.md#clear-and-simple-design One comparison decides whether the directory is read again.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A time that cannot prove the reading has the directory read again.
   * @evidence contracts/common.md#meaningful-documentation The summary states the condition and the result.
   * @evidence contracts/portability.md#os-neutral-implementation The time's own granularity decides the slack.
   * @evidence contracts/performance.md#efficient-algorithms One `stat`, and a listing only where the time does not prove the reading.
   * @evidence contracts/performance.md#reuse-equivalent-work A settled directory is not asked again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The new entries replace the former ones.
   */
  public settle(directory: string): boolean {
    const last = this.readings.get(directory);
    if (last?.settled === true) return false;
    if (last !== undefined) {
      const time = WatchFileSnapshot.changedAt(
        WatchFileSnapshot.stat(directory),
      );
      const changedAt = this.times?.changedAt(directory, time) ?? time;
      if (changedBeforeRead(changedAt, last.since)) {
        last.settled = true;
        return false;
      }
    }
    let next: Reading;
    try {
      next = this.read(directory);
    } catch {
      this.readings.delete(directory);
      return last !== undefined && last.entries.length !== 0;
    }
    next.settled = true;
    this.readings.set(directory, next);
    return !sameEntries(last?.entries ?? [], next.entries);
  }

  /**
   * Whether the directory stands and its entries are settled.
   *
   * @evidence contracts/common.md#principled-implementation Only a directory listed or compared beside its open watch answers.
   * @evidence contracts/common.md#clear-and-simple-design One lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown directory is not taken for a missing one.
   * @evidence contracts/common.md#meaningful-documentation The summary states both conditions.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidence contracts/performance.md#efficient-algorithms One lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The kept answer saves a `stat`.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public stands(directory: string): boolean {
    return this.readings.get(directory)?.settled === true;
  }

  /**
   * What stands at a location, by the settled entries of its directory.
   *
   * @returns Its entry, null when nothing stands there, or undefined when only
   *   the filesystem can tell: the directory is not settled, or the listing may
   *   spell the name otherwise.
   * @evidence contracts/common.md#principled-implementation An exact name answers; a name that differs in case alone, or one a listing can spell otherwise, answers nothing.
   * @evidence contracts/common.md#clear-and-simple-design Three answers for the three states a caller distinguishes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No case policy is assumed for the directory.
   * @evidence contracts/common.md#meaningful-documentation The result lists every state.
   * @evidence contracts/portability.md#os-neutral-implementation Native path splitting; non-ASCII and short names are left to the filesystem on every platform.
   * @evidence contracts/performance.md#efficient-algorithms A directory's names are indexed at the first question and looked up afterwards.
   * @evidence contracts/performance.md#reuse-equivalent-work The index belongs to the reading.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The index goes with its reading.
   */
  public entry(location: string): fs.Dirent | null | undefined {
    const reading = this.readings.get(path.dirname(location));
    if (reading?.settled !== true) return undefined;
    const name = path.basename(location);
    if (UNSETTLED_NAME.test(name)) return undefined;
    reading.names ??= indexNames(reading.entries);
    const found = reading.names.get(name.toLowerCase());
    if (found === undefined) return null;
    return found.name === name ? found : undefined;
  }

  private read(directory: string): Reading {
    const since = Date.now();
    return {
      entries: this.readDirectory(directory, { withFileTypes: true }),
      names: undefined,
      settled: false,
      since,
    };
  }
}

type Reading = {
  entries: fs.Dirent[];
  /** The entries by name in lower case, once one was asked for. */
  names: Map<string, fs.Dirent> | undefined;
  /** Whether nothing can have changed since without being announced. */
  settled: boolean;
  /** When the reading began. */
  since: number;
};

/**
 * A name a listing can spell differently: one with a character past `}`, which
 * covers every non-ASCII letter and the tilde of a Windows short name.
 */
export const UNSETTLED_NAME = /[^ -}]/;

function indexNames(entries: readonly fs.Dirent[]): Map<string, fs.Dirent> {
  const names = new Map<string, fs.Dirent>();
  for (const entry of entries) names.set(entry.name.toLowerCase(), entry);
  return names;
}

function sameEntries(
  left: readonly fs.Dirent[],
  right: readonly fs.Dirent[],
): boolean {
  if (left.length !== right.length) return false;
  const kinds = new Map(left.map((entry) => [entry.name, kindOf(entry)]));
  return right.every((entry) => kinds.get(entry.name) === kindOf(entry));
}

function kindOf(entry: fs.Dirent): string {
  if (entry.isSymbolicLink()) return "link";
  return entry.isDirectory() ? "directory" : "other";
}
