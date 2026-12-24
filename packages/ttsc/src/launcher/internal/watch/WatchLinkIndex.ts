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
 * @evidence contracts/performance.md#efficient-algorithms One listing per parent directory, one metadata read per marked, unusual or named entry.
 * @evidence contracts/performance.md#reuse-equivalent-work Answers hold across memberships until an event names the entry or the caller forgets them.
 * @evidence contracts/performance.md#bound-retention-and-release-resources `retain` drops the parents no watched directory needs, and named entries are held until the next `settle`.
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

  /** The answer each named entry had, for `settle` to compare. */
  private readonly named = new Map<string, boolean | undefined>();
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
   * @evidence contracts/performance.md#efficient-algorithms One listing for the first entry of a parent, a map lookup for every other one.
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
    }
    // What follows the parent is the name, with or without its separator.
    const settled = !UNSETTLED_NAME.test(location.slice(parent.length));
    if (settled && entries.size === 0) return false;
    if (settled && !entries.has(key)) return false;
    let link = entries.get(key);
    if (link === undefined) entries.set(key, (link = this.isLink(location)));
    return link;
  }

  /**
   * Doubt the answer for an entry an event named, and the answers for
   * everything below it when it is a directory already listed: another
   * directory may stand there now.
   *
   * @evidence contracts/common.md#principled-implementation An entry becomes or stops being a link only through an event that names it or a directory above it.
   * @evidence contracts/common.md#clear-and-simple-design The entry is marked, so the next question confirms it; the listings below it are dropped, so the next question lists them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The old answer is kept beside the doubt instead of being trusted.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidence contracts/portability.md#os-neutral-implementation The same path keys as the question, with the native separator bounding what lies below.
   * @evidence contracts/performance.md#efficient-algorithms Constant work for an entry, and none for one of a directory nobody asked about. Only an event naming a listed directory visits the listed parents.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated events for one entry leave one doubt, and listings elsewhere keep their answers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Doubts are released by the next `settle`.
   */
  public doubt(location: string): void {
    const key = this.keyOf(location);
    if (this.parents.has(key)) {
      for (const parent of this.parents.keys())
        if (parent === key || parent.startsWith(key + path.sep))
          this.parents.delete(parent);
      this.forgotten = true;
    }
    const entries = this.parents.get(this.keyOf(path.dirname(location)));
    if (entries === undefined) return;
    if (!this.named.has(location))
      this.named.set(location, entries.has(key) ? entries.get(key) : false);
    entries.set(key, undefined);
  }

  /**
   * Forget the entries of one directory, which hold others now.
   *
   * @evidence contracts/common.md#principled-implementation The next question lists the directory again, and `settle` tells that any answer may have moved.
   * @evidence contracts/common.md#clear-and-simple-design One deletion.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer of the former listing survives.
   * @evidence contracts/common.md#meaningful-documentation The summary states when the caller asks for it.
   * @evidence contracts/portability.md#os-neutral-implementation The caller's key names the directory.
   * @evidence contracts/performance.md#efficient-algorithms One lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work Every other listing stays.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The former listing is released.
   */
  public relist(directory: string): void {
    if (this.parents.delete(this.keyOf(directory))) this.forgotten = true;
  }

  /**
   * Forget every answer, after events that carried no name.
   *
   * @evidence contracts/common.md#principled-implementation Without a name nothing tells which answer still holds.
   * @evidence contracts/common.md#clear-and-simple-design Both maps clear together and the next `settle` reports it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is kept on a guess.
   * @evidence contracts/common.md#meaningful-documentation The summary states when a caller needs it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidence contracts/performance.md#efficient-algorithms Clearing is linear in the parents listed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The call exists to end reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing survives the call.
   */
  public forget(): void {
    this.parents.clear();
    this.named.clear();
    this.forgotten = true;
  }

  /**
   * The doubted entries whose answer moved since the last call, or undefined
   * when whole listings were dropped meanwhile and any answer may have moved.
   *
   * @evidence contracts/common.md#principled-implementation Each doubted entry is asked again and compared with the answer it had.
   * @evidence contracts/common.md#clear-and-simple-design The caller learns exactly what to reconsider.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An entry that was never confirmed counts as moved, since no answer of it was used.
   * @evidence contracts/common.md#meaningful-documentation The summary states both results.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The question owns the native calls.
   * @evidence contracts/performance.md#efficient-algorithms One metadata read per doubted entry.
   * @evidence contracts/performance.md#reuse-equivalent-work Entries no event named are not asked again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The doubts are released.
   */
  public settle(): readonly string[] | undefined {
    if (this.forgotten) {
      this.forgotten = false;
      this.named.clear();
      return undefined;
    }
    if (this.named.size === 0) return [];
    const moved = [...this.named]
      .filter(([location, before]) => this.has(location) !== before)
      .map(([location]) => location);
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
   * @evidence contracts/performance.md#efficient-algorithms Two path keys per watched directory and one lookup per listed parent.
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
      if (!wanted.has(parent)) this.parents.delete(parent);
  }
}

function isSymbolicLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}
