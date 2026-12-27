import fs from "node:fs";
import path from "node:path";

import { compilerMayReadName } from "./compilerMayReadName";

/**
 * What a directory an event named holds now, for the question whether it moves
 * Program membership.
 *
 * Its entries were not announced when it was moved in whole, so every file the
 * compiler may read is named, at every depth. An entry that is neither a file
 * nor a directory, such as a link, is named itself, since its target is never
 * walked. More than 1,024 entries, or a directory that cannot be read, answer
 * that the names are incomplete. During registration the caller can open
 * watches on newly discovered children before the walk enters them (#3449).
 *
 * @evidence contracts/common.md#principled-implementation Current directory entries decide; a bound or a failed read is reported as incomplete rather than as absence.
 * @evidence contracts/common.md#clear-and-simple-design One walk yields the candidate files, the directories to watch and whether both are complete.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The name rule is the one every directory event uses; no directory name is exempted.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is named, what is not walked and what makes the answer incomplete.
 * @evidence contracts/portability.md#os-neutral-implementation Node enumerates and joins native entries on every host.
 * @evidence contracts/performance.md#efficient-algorithms Each entry is visited once, up to the stated bound. Registration receives siblings together and only the caller opens watches.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each event asks about the directory as it is.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The entry bound limits the returned arrays; no handle stays open.
 */
export function readCreatedDirectory(
  /** The directory the event named. */
  root: string,
  /** Extensions of the current members, in lower case. */
  extensions: ReadonlySet<string>,
  /** Suffixes the configured content mappers admit, in lower case. */
  mapped: readonly string[] = [],
  /** Entries observed by this watch, including their native kinds. */
  readEntries?: (directory: string) => fs.Dirent[],
  /** Cover these immediate children before reading their own entries. */
  beforeChildren?: (children: readonly string[]) => void,
): CreatedDirectory {
  const result: CreatedDirectory = {
    complete: true,
    directories: [],
    files: [],
    root,
  };
  const pending = [root];
  let walked = 0;
  for (
    let current = pending.pop();
    current !== undefined;
    current = pending.pop()
  ) {
    let entries: fs.Dirent[];
    try {
      entries =
        readEntries?.(current) ??
        fs.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      // A directory that vanished meanwhile holds nothing.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        result.directories.push(current);
        result.complete = false;
      }
      continue;
    }
    result.directories.push(current);
    const start = pending.length;
    for (const entry of entries) {
      if (++walked > MAX_ENTRIES) return { ...result, complete: false };
      const location = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(location);
      else if (
        !entry.isFile() ||
        compilerMayReadName(
          location,
          (extension) => extensions.has(extension),
          mapped,
        )
      )
        result.files.push(location);
    }
    if (pending.length !== start) beforeChildren?.(pending.slice(start));
  }
  return result;
}

/**
 * One directory's entries, as {@link readCreatedDirectory} found them.
 *
 * @evidence contracts/common.md#principled-implementation `complete` separates a full answer from one the bound or a failed read cut short.
 * @evidence contracts/common.md#clear-and-simple-design Four fields name the directory, what it holds and whether that is everything.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The type executes nothing.
 * @evidence contracts/common.md#meaningful-documentation Each field states which entries it covers.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type stores paths without interpreting them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type executes no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type coordinates no reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Both arrays stay within the walk's entry bound.
 */
export type CreatedDirectory = {
  /** Whether {@link files} and {@link directories} name everything. */
  complete: boolean;
  /** The directory itself and every directory below it. */
  directories: string[];
  /** Files the compiler may read, and entries that are no plain file. */
  files: string[];
  /** The directory that was read. */
  root: string;
};

const MAX_ENTRIES = 1_024;
