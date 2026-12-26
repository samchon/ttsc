import fs from "node:fs";
import path from "node:path";

import { UNSETTLED_NAME } from "./DirectoryReadings";

/**
 * Which entries of the watched directories are links.
 *
 * A directory watch hears a change of its entries, but not one behind an entry
 * that is a link: an edit of the target belongs to the target's own directory.
 * A recursive Windows watch stops at a junction or a symbolic link for the same
 * reason. So a file or directory behind a link needs a watcher of its own
 * (samchon/ttsc#2230, samchon/ttsc#2268). Almost no entry is a link, and a
 * Program names thousands of them, so the index lists each parent directory
 * once and asks the filesystem again only about entries an event named.
 *
 * A Windows listing marks every reparse point as a link, a cloud placeholder
 * included. A marked entry is therefore confirmed by its own metadata before it
 * counts. A name the listing can spell differently, one with a non-ASCII letter
 * or a Windows short name, is confirmed the same way whatever the listing
 * says.
 *
 * @evidence contracts/common.md#principled-implementation The directory entry's own metadata decides whether a watcher stops there. Nothing is concluded from two physical paths that look alike.
 * @evidence contracts/common.md#clear-and-simple-design One question, one way to doubt an answer and one report of the answers that moved. The topology decides what to watch.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A reparse point that is no link is not treated as one, and a name the listing may spell differently is not taken for an ordinary entry.
 * @evidence contracts/common.md#meaningful-documentation The prose names the backend limit, why a listing alone is not enough and which names it does not settle.
 * @evidence contracts/portability.md#os-neutral-implementation Node's directory entries and link metadata cover junctions and symbolic links alike. The caller's path keys decide which spellings name one entry.
 * @evidence contracts/performance.md#efficient-algorithms One listing per parent and one edge per occupied directory component. An event visits only the affected subtree and its path.
 * @evidence contracts/performance.md#reuse-equivalent-work Answers hold across memberships until an event names the entry or the caller forgets them.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Listed parents hold their ancestor paths, possible links and directly queried unusual names. At most 1,024 pending events add exceptions until settlement.
 */
export class WatchLinkIndex {
  /**
   * The marked entries of each listed parent, by the path keys of both. An
   * undefined answer still needs its confirmation.
   */
  private readonly parents = new Map<
    string,
    Map<string, boolean | undefined>
  >();

  /** Paths to listings can pass through directories never listed (#3221). */
  private readonly children = new Map<string, Set<string>>();

  /** First answer per entry, including aliases of the same watch key. */
  private readonly named = new Map<
    string,
    { before: boolean | undefined; location: string }
  >();
  private forgotten = false;

  /**
   * @param keyOf The caller's path key, equal for spellings of one entry.
   * @param readDirectory The entries of one directory, each with its own kind.
   * @param isLink The confirmation of one entry; native `lstatSync` by default.
   */
  public constructor(
    private readonly keyOf: (location: string) => string,
    private readonly readDirectory: (
      directory: string,
    ) => readonly Pick<fs.Dirent, "isSymbolicLink" | "name">[],
    private readonly isLink: (location: string) => boolean = isSymbolicLink,
  ) {}

  /**
   * Whether the entry at `location` is a link.
   *
   * @evidence contracts/common.md#principled-implementation A listing that does not mark the entry proves it is no link; a marked one is confirmed by its own metadata.
   * @evidence contracts/common.md#clear-and-simple-design The parent's listing answers first and the confirmation follows only where it is needed.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed listing proves nothing and is not remembered; the entry's own metadata answers instead.
   * @evidence contracts/common.md#meaningful-documentation The summary states the question.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions split the location; a volume root has no entry.
   * @evidence contracts/performance.md#efficient-algorithms The first query lists the parent and joins its path to the nearest indexed ancestor. Siblings share both operations.
   * @evidence contracts/performance.md#reuse-equivalent-work Each parent is listed once and each marked entry confirmed once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retention belongs to `retain`.
   */
  public has(location: string, key: string = this.keyOf(location)): boolean {
    const parent = path.dirname(location);
    if (parent === location) return false;
    // Folding case keeps the separators where they are.
    const parentKey =
      key.length === location.length
        ? key.slice(0, parent.length)
        : path.dirname(key);
    let entries = this.parents.get(parentKey);
    if (entries === undefined) {
      entries = new Map();
      try {
        for (const entry of this.readDirectory(parent))
          if (entry.isSymbolicLink())
            entries.set(this.keyOf(path.join(parent, entry.name)), undefined);
      } catch {
        return this.isLink(location);
      }
      this.parents.set(parentKey, entries);
      for (let child = parentKey; ; ) {
        const ancestor = path.dirname(child);
        if (ancestor === child) break;
        const siblings = this.children.get(ancestor);
        if (siblings !== undefined) {
          siblings.add(child);
          break;
        }
        this.children.set(ancestor, new Set([child]));
        child = ancestor;
      }
    }
    return this.confirm(
      entries,
      key,
      location,
      UNSETTLED_NAME.test(location.slice(parent.length)),
    );
  }

  /**
   * Only a direct question about an unusual name needs an explicit negative.
   * A settled event must leave no history of ordinary or vanished files.
   */
  private confirm(
    entries: Map<string, boolean | undefined>,
    key: string,
    location: string,
    unusual: boolean,
  ): boolean {
    if (!unusual && (entries.size === 0 || !entries.has(key))) return false;
    const known = entries.get(key);
    if (known !== undefined) return known;
    const link = this.isLink(location);
    if (link || unusual) entries.set(key, link);
    else entries.delete(key);
    return link;
  }

  /**
   * Doubt an entry and discard every listing beneath it. Like the topology's
   * lost-name scan, keep at most 1,024 names. After that a fresh listing of
   * the affected parent replaces individual confirmations (#3221).
   *
   * @evidence contracts/common.md#principled-implementation An entry becomes or stops being a link only through an event that names it or a directory above it.
   * @evidence contracts/common.md#clear-and-simple-design The entry is marked, so the next question confirms it; the listings below it are dropped, so the next question lists them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The old answer is kept beside the doubt instead of being trusted.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidence contracts/portability.md#os-neutral-implementation Native dirname on the caller's lexical keys keeps distinct volumes and prefix siblings separate.
   * @evidence contracts/performance.md#efficient-algorithms Ordinary events cost indexed lookups. A subtree removal visits its indexed components once and prunes the empty path above it. Overflow removes one parent listing.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated events for one entry leave one doubt, and listings elsewhere keep their answers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The next settlement releases the pending names. The limit also applies when no event triggers settlement.
   */
  public doubt(location: string): void {
    const key = this.keyOf(location);
    if (this.parents.has(key) || this.children.has(key)) {
      const pending = [key];
      for (const directory of pending) {
        this.parents.delete(directory);
        const children = this.children.get(directory);
        if (children === undefined) continue;
        for (const child of children) pending.push(child);
        this.children.delete(directory);
      }
      this.prune(key);
      this.forgotten = true;
    }
    const parent = path.dirname(key);
    const entries = this.parents.get(parent);
    if (entries === undefined) return;
    if (!this.named.has(key)) {
      if (this.named.size === 1_024) {
        this.parents.delete(parent);
        this.prune(parent);
        this.forgotten = true;
        return;
      }
      this.named.set(key, {
        before: entries.has(key) ? entries.get(key) : false,
        location,
      });
    }
    entries.set(key, undefined);
  }

  /** Remove the path to a retired listing up to the first surviving branch. */
  private prune(directory: string): void {
    while (!this.children.has(directory)) {
      const parent = path.dirname(directory);
      if (parent === directory) return;
      const siblings = this.children.get(parent)!;
      siblings.delete(directory);
      if (siblings.size !== 0) return;
      this.children.delete(parent);
      if (this.parents.has(parent)) return;
      directory = parent;
    }
  }

  /**
   * Forget the entries of one directory, which hold others now.
   *
   * @evidence contracts/common.md#principled-implementation The next question lists the directory again, and `settle` tells that any answer may have moved.
   * @evidence contracts/common.md#clear-and-simple-design One deletion retires the listing and any path kept solely for it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer of the former listing survives.
   * @evidence contracts/common.md#meaningful-documentation The summary states when the caller asks for it.
   * @evidence contracts/portability.md#os-neutral-implementation The caller's key names the directory.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and at most one walk up the retired path.
   * @evidence contracts/performance.md#reuse-equivalent-work Every other listing stays.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The former listing is released.
   */
  public relist(directory: string): void {
    const key = this.keyOf(directory);
    if (this.parents.delete(key)) {
      this.prune(key);
      this.forgotten = true;
    }
  }

  /**
   * Forget every answer, after events that carried no name.
   *
   * @evidence contracts/common.md#principled-implementation Without a name nothing tells which answer still holds.
   * @evidence contracts/common.md#clear-and-simple-design All maps clear together and the next `settle` reports it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is kept on a guess.
   * @evidence contracts/common.md#meaningful-documentation The summary states when a caller needs it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidence contracts/performance.md#efficient-algorithms Three map clears release all listings, occupied directory paths and pending names.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The call exists to end reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing survives the call.
   */
  public forget(): void {
    this.parents.clear();
    this.children.clear();
    this.named.clear();
    this.forgotten = true;
  }

  /**
   * The doubted entries whose answer moved since the last call, or undefined
   * when whole listings were dropped meanwhile and any answer may have moved.
   *
   * @evidence contracts/common.md#principled-implementation Confirm pending entries in surviving listings. Dropping any listing requires the caller to reconsider all answers.
   * @evidence contracts/common.md#clear-and-simple-design The caller learns exactly what to reconsider.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An entry that was never confirmed counts as moved, since no answer of it was used.
   * @evidence contracts/common.md#meaningful-documentation The summary states both results.
   * @evidence contracts/portability.md#os-neutral-implementation Native dirname finds the parent of the watch key. Confirmation uses the original spelling.
   * @evidence contracts/performance.md#efficient-algorithms At most one metadata read per pending key. A discarded listing is never reopened here.
   * @evidence contracts/performance.md#reuse-equivalent-work Entries no event named are not asked again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The doubts are released.
   */
  public settle(): readonly string[] | undefined {
    if (!this.forgotten && this.named.size === 0) return [];
    const moved: string[] | undefined = this.forgotten ? undefined : [];
    for (const [key, { before, location }] of this.named) {
      const entries = this.parents.get(path.dirname(key));
      if (entries && this.confirm(entries, key, location, false) !== before)
        moved?.push(location);
    }
    this.forgotten = false;
    this.named.clear();
    return moved;
  }

  /**
   * Keep only the parents of the watched directories and of their entries.
   *
   * @evidence contracts/common.md#principled-implementation A question names a watched directory or an entry of one, so no other parent is asked about again soon.
   * @evidence contracts/common.md#clear-and-simple-design One set of the wanted parents filters the map.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A dropped parent is listed again when it is asked about, never assumed to hold no link.
   * @evidence contracts/common.md#meaningful-documentation The summary states what survives.
   * @evidence contracts/portability.md#os-neutral-implementation Native `dirname` names the parents.
   * @evidence contracts/performance.md#efficient-algorithms Two path keys per watched directory and one lookup per listed parent. Empty path components leave once.
   * @evidence contracts/performance.md#reuse-equivalent-work Every surviving parent keeps its answers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The map holds at most two parents per watched directory afterwards.
   */
  public retain(directories: Iterable<string>): void {
    const wanted = new Set<string>();
    for (const directory of directories) {
      wanted.add(this.keyOf(directory));
      wanted.add(this.keyOf(path.dirname(directory)));
    }
    for (const parent of this.parents.keys())
      if (!wanted.has(parent)) {
        this.parents.delete(parent);
        this.prune(parent);
      }
  }
}

function isSymbolicLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}
