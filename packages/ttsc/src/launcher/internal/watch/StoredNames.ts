import path from "node:path";

/**
 * The names under which a folder stores the entries a watch tracks.
 *
 * Where names compare without letter case, a tracked name finds its entry
 * whatever the disk calls it. A rename in letter case alone then looks like a
 * save, while a load of the Program can give the source another name
 * (samchon/ttsc#3689). Only the folder's listing tells the two apart: macOS
 * resolves a path without correcting its letters, and an event can carry the
 * name its writer used.
 *
 * A tracked name can also differ from the stored one for good, because an
 * import spelled it so. The stored name is therefore kept once it was seen, and
 * the same name is never told twice.
 *
 * @evidence contracts/common.md#principled-implementation The folder's own listing gives the stored name, and it is compared with the one last seen instead of with an assumption about the event.
 * @evidence contracts/common.md#clear-and-simple-design One map from an entry's key to its last stored name answers for files and folders alike. The topology decides what a changed name means.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An event's name alone never tells a rename; it only asks for the listing.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a tracked name hides a rename and why a differing name can be ordinary.
 * @evidence contracts/portability.md#os-neutral-implementation The caller's keys carry the measured case policy, so two names meet here only where the folder ignores letter case. No system is assumed to do so.
 * @evidence contracts/performance.md#efficient-algorithms A name that is known costs one lookup and no filesystem call. Another one costs a walk of one listing.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller holds the listings of one event batch, so a folder is read once for all of its entries.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only entries seen under another name are kept, and `retain` drops those the topology no longer tracks.
 */
export class StoredNames {
  /** The last stored name of each entry that had another one, by its key. */
  private readonly names = new Map<string, string>();

  /** @param list Answers the names a folder stores; it may throw. */
  public constructor(
    private readonly list: (directory: string) => readonly string[],
  ) {}

  /**
   * Whether an entry goes by another name than the watch knows it by.
   *
   * @param key The topology's key of the entry.
   * @param location The entry as an event or a listing names it.
   * @param tracked The path under which the topology tracks it.
   * @evidence contracts/common.md#principled-implementation A name seen on the disk replaces the tracked one, which an import can have spelled.
   * @evidence contracts/common.md#clear-and-simple-design Only the last component is compared, since a folder's rename is an event of that folder.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The answer only asks for a listing or a closer look and reports no change.
   * @evidence contracts/common.md#meaningful-documentation The parameters tell the tracked path from the observed one.
   * @evidence contracts/portability.md#os-neutral-implementation The native path rules take the last component, and the letters are compared exactly.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup and one comparison, without a filesystem call.
   * @evidence contracts/performance.md#reuse-equivalent-work The stored name read before answers later events.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The method keeps nothing.
   */
  public differs(key: string, location: string, tracked: string): boolean {
    return (
      (this.names.get(key) ?? path.basename(tracked)) !==
      path.basename(location)
    );
  }

  /**
   * Read the stored name of an entry an event names, and answer the entry's
   * path under it when the watch did not know it yet.
   *
   * @param key The topology's key of the entry.
   * @param location The entry as the event names it.
   * @param tracked The path under which the topology tracks it.
   * @param listed The listings of the present event batch, by folder.
   * @returns Undefined when the name is the one last seen, or when the entry
   *   was never seen under a name other than the tracked one.
   * @evidence contracts/common.md#principled-implementation An unreadable folder leaves the event's own name as the best evidence, so the question is asked rather than dropped.
   * @evidence contracts/common.md#clear-and-simple-design One read, one comparison and one record decide each entry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The disk's present name decides; a differing event alone is not reported twice.
   * @evidence contracts/common.md#meaningful-documentation The return states both cases in which nothing is told.
   * @evidence contracts/portability.md#os-neutral-implementation The exact name wins over one that differs in letter case, as in a folder that holds both.
   * @evidence contracts/performance.md#efficient-algorithms One walk of the folder's names, which ends at the exact one.
   * @evidence contracts/performance.md#reuse-equivalent-work Entries of one folder share the listing the batch holds.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One name is kept for each entry; the listings belong to the caller's batch.
   */
  public take(
    key: string,
    location: string,
    tracked: string,
    listed: Map<string, readonly string[]>,
  ): string | undefined {
    const directory = path.dirname(location);
    const name = path.basename(location);
    let entries = listed.get(directory);
    if (entries === undefined) {
      try {
        entries = this.list(directory);
      } catch {
        entries = [];
      }
      listed.set(directory, entries);
    }
    const folded = name.toLowerCase();
    let stored: string | undefined;
    for (const entry of entries) {
      if (entry === name) {
        stored = entry;
        break;
      }
      if (entry.toLowerCase() === folded) stored = entry;
    }
    stored ??= name;
    const known = this.names.get(key);
    if (known === stored) return undefined;
    if (
      known === undefined &&
      stored === name &&
      stored === path.basename(tracked)
    )
      return undefined;
    this.names.set(key, stored);
    return path.join(directory, stored);
  }

  /**
   * Forget the entries that are tracked no longer.
   *
   * @param tracked Whether the topology still tracks an entry, by its key.
   * @evidence contracts/common.md#principled-implementation An entry that comes back is a new one, whose name was never seen.
   * @evidence contracts/common.md#clear-and-simple-design The topology's own keys decide what stays.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is dropped by age or number, which could tell a name twice.
   * @evidence contracts/common.md#meaningful-documentation The parameter names the authority over what stays.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Only keys of the topology are compared.
   * @evidence contracts/performance.md#efficient-algorithms The walk covers only the entries that had another name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal produces no answer to use again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The map never holds more than the tracked entries.
   */
  public retain(tracked: (key: string) => boolean): void {
    for (const key of this.names.keys())
      if (!tracked(key)) this.names.delete(key);
  }
}
