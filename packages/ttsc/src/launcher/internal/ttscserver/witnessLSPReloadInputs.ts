import fs from "node:fs";
import path from "node:path";

import { isNetworkFolder } from "../../../internal/pathIdentity/keepDrive";
import { realPath } from "../../../internal/pathIdentity/realPath";
import { LocalEntryTimes } from "../watch/LocalEntryTimes";
import { WatchFileSnapshot } from "../watch/WatchFileSnapshot";
import { changedBeforeRead } from "../watch/planCompilerDirectoryWatchEvent";

/**
 * Start observing before a plugin selection is loaded, and answer afterwards
 * whether the inputs it reported stood as they are now since then.
 *
 * A path stands when nothing on the way to it moved. An existing file, link and
 * link target tell by their change time. An absent one tells by the change time
 * of the nearest existing directory, whose entries it would have been. A
 * directory above an input may have been replaced by an older one, so it tells
 * by its own change time too, except for those above `project`: unrelated
 * entries come and go in a home or temporary folder, and their identity was
 * recorded before the load.
 *
 * Every doubt answers no, which costs the caller a confirming load. The clock of
 * a network drive is one: what changed there within a day is not proven to have
 * stood (`LocalEntryTimes`).
 *
 * @param project The project directory, known before the load.
 * @returns A predicate over the exact files and the directories of a selection.
 *   A directory counts by all its entries, or by the named ones alone.
 * @evidence contracts/common.md#principled-implementation Change times and pre-recorded directory identities decide each component of a path; a missing time, a link cycle and an unreadable entry never prove that an input stood.
 * @evidence contracts/common.md#clear-and-simple-design One closure holds the start and the known directories; files, absent entries and directories are three small rules over the same walk.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path, platform or plugin name is exempted; ancestors of the project are compared by identity instead of being ignored.
 * @evidence contracts/common.md#meaningful-documentation The prose states what tells for each kind of path, why ancestors differ and what doubt costs.
 * @evidence contracts/portability.md#os-neutral-implementation Native lstat, readlink and path operations are used throughout; a filesystem without change times proves nothing, and time granularity keeps the shared slack.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct path component is examined once per question, so the cost follows the distinct components of the reported inputs, with one lstat each and one readlink per link.
 * @evidence contracts/performance.md#reuse-equivalent-work Inputs sharing directories share their answers within one question; a later question reads the disk again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The closure retains one identity per ancestor of the project until its caller drops it.
 */
export function witnessLSPReloadInputs(project: string): (inputs: {
  directories: Iterable<{
    location: string;
    names?: readonly string[];
  }>;
  files: Iterable<string>;
}) => boolean {
  const since = Date.now();
  const times = new LocalEntryTimes(isNetworkFolder);
  const known = new Map<string, string>();
  const start = path.resolve(project);
  for (const spelling of [start, realPath(start)])
    for (let location = spelling; ; ) {
      const stats = inspect(location);
      if (stats?.isDirectory()) known.set(location, identity(stats));
      const parent = path.dirname(location);
      if (parent === location) break;
      location = parent;
    }

  return ({ directories, files }) => {
    const answers = new Map<string, boolean>();
    const once = (key: string, decide: () => boolean): boolean => {
      const answer = answers.get(key);
      if (answer !== undefined) return answer;
      // A link cycle leads back here before anything is proven.
      answers.set(key, false);
      const decided = decide();
      answers.set(key, decided);
      return decided;
    };
    const predates = (location: string, stats: fs.BigIntStats): boolean =>
      stats.ctimeNs > 0n &&
      changedBeforeRead(
        times.changedAt(location, WatchFileSnapshot.changedAt(stats)),
        since,
      );
    /** Whether the link at `location` and what it leads to stood. */
    const link = (location: string, stats: fs.BigIntStats): boolean => {
      if (!predates(location, stats)) return false;
      try {
        return entry(
          path.resolve(path.dirname(location), fs.readlinkSync(location)),
        );
      } catch {
        return false;
      }
    };
    /** Whether `location` is the directory it was, whatever its entries. */
    const directory = (location: string): boolean =>
      once(`directory\0${location}`, () => {
        const parent = path.dirname(location);
        if (parent !== location && !directory(parent)) return false;
        const stats = inspect(location);
        if (stats === undefined) return false;
        if (stats.isSymbolicLink()) return link(location, stats);
        return (
          known.get(location) === identity(stats) || predates(location, stats)
        );
      });
    /** Whether the entries of `location` are those it had. */
    const entries = (location: string): boolean => {
      if (!directory(location)) return false;
      const stats = follow(location);
      return stats !== undefined && predates(location, stats);
    };
    /** Whether `location` stood, present or absent. */
    const entry = (location: string): boolean =>
      once(`entry\0${location}`, () => {
        const parent = path.dirname(location);
        const stats = inspect(location);
        if (stats === undefined)
          return (
            parent !== location &&
            (follow(parent)?.isDirectory() ? entries(parent) : entry(parent))
          );
        if (stats.isDirectory()) return directory(location);
        if (!directory(parent)) return false;
        return stats.isSymbolicLink()
          ? link(location, stats)
          : predates(location, stats);
      });

    for (const file of files) if (!entry(path.resolve(file))) return false;
    for (const { location, names } of directories) {
      const resolved = path.resolve(location);
      if (!follow(resolved)?.isDirectory()) {
        if (!entry(resolved)) return false;
      } else if (names === undefined) {
        if (!entries(resolved)) return false;
      } else if (
        !directory(resolved) ||
        !names.every((name) => entry(path.join(resolved, name)))
      )
        return false;
    }
    return true;
  };
}

/** Metadata of the entry itself, or undefined when it cannot be read. */
function inspect(location: string): fs.BigIntStats | undefined {
  try {
    return fs.lstatSync(location, { bigint: true });
  } catch {
    return undefined;
  }
}

/** Metadata of what the entry leads to, or undefined when it cannot be read. */
function follow(location: string): fs.BigIntStats | undefined {
  try {
    return fs.statSync(location, { bigint: true });
  } catch {
    return undefined;
  }
}

/** Birth time tells a directory from a later one that took over its inode. */
function identity(stats: fs.BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`;
}
