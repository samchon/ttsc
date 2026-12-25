/** One project's normalized input spellings and its invalidation flag. */
type Listing = {
  inputs: readonly string[];
  stale: boolean;
};

type Listings = ReadonlyMap<string, Listing>;
type MemberKeys = ReadonlyMap<string, string>;

/**
 * Route edits by registered member key (#3186).
 *
 * Reports replace listing records even when membership stays the same. The
 * index stores project paths so a hit always marks a current record.
 *
 * @evidence contracts/common.md#principled-implementation Every project naming the key is stale. A path outside the listings can affect every project.
 * @evidence contracts/common.md#clear-and-simple-design Publication updates the ownership relation. Invalidation marks only current records.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A duplicate spelling cannot add a second contribution from one project.
 * @evidence contracts/common.md#meaningful-documentation The distinction between membership and current flags explains why ownership stores project paths.
 * @evidence contracts/portability.md#os-neutral-implementation Registration supplies keys under the observed directory policy and reports replacements.
 * @evidence contracts/performance.md#efficient-algorithms The first multi-project edit indexes the inputs. Later known edits visit only their owners. A changed topology compares project records and visits the old and new inputs of changed projects.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal memberships retain ownership across new records. A changed directory policy invalidates the whole relation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A shared key alone needs a set. Retired contributions are removed and a sole project holds no index.
 */
export class WatchListingOwners {
  private listings: Listings = new Map();
  private keys: MemberKeys = new Map();
  private owners: Map<string, string | Set<string>> | undefined;

  /**
   * The same keys map means every project kept its inputs. Surviving inputs
   * keep their registered keys unless the directory policy changed.
   *
   * @evidence contracts/common.md#principled-implementation Remove departed contributions with their old keys before adding current contributions. Replace the listing records even when their input arrays survive.
   * @evidence contracts/common.md#clear-and-simple-design Publication owns both membership snapshots. Only an existing index needs incremental maintenance.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A change in key policy discards all previous ownership. The next lookup derives it from the new registration.
   * @evidence contracts/common.md#meaningful-documentation The comment states when map identity permits reuse and when key policy overrides that shortcut.
   * @evidence contracts/portability.md#os-neutral-implementation Both generations supply the keys computed by the caller under their respective directory policies.
   * @evidence contracts/performance.md#efficient-algorithms Updating an existing index visits both project maps and the inputs of changed records. Reset and unchanged publication take constant work.
   * @evidence contracts/performance.md#reuse-equivalent-work Identical input arrays preserve their contributions. Identical key maps skip the project walks.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the current records and keys remain. A departing owner leaves its set and a sole project releases the whole index.
   */
  public publish(listings: Listings, keys: MemberKeys, rekeyed: boolean): void {
    if (rekeyed || listings.size <= 1) this.owners = undefined;
    else if (this.owners !== undefined && keys !== this.keys) {
      for (const [project, record] of this.listings) {
        if (record.inputs === listings.get(project)?.inputs) continue;
        for (const file of record.inputs)
          this.remove(this.keys.get(file)!, project);
      }
      for (const [project, record] of listings) {
        if (record.inputs === this.listings.get(project)?.inputs) continue;
        for (const file of record.inputs) this.add(keys.get(file)!, project);
      }
    }
    this.listings = listings;
    this.keys = keys;
  }

  /**
   * Mark every current owner stale. A missing or unknown key can affect any
   * project. A sole project needs no index to make that decision.
   *
   * @evidence contracts/common.md#principled-implementation A shared edit invalidates each project that lists it. Without an owner the safe scope is every current project.
   * @evidence contracts/common.md#clear-and-simple-design A hit selects one name or a set of names. All other cases share one pass over current listings.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The index supplies names only. Each write targets the current record, including after a publication with unchanged inputs.
   * @evidence contracts/common.md#meaningful-documentation The comment describes the fallback for missing keys and the single-project case.
   * @evidence contracts/portability.md#os-neutral-implementation The lookup uses the registered key verbatim, preserving the caller's case and separator rules.
   * @evidence contracts/performance.md#efficient-algorithms The first named multi-project edit indexes all inputs. A hit then visits only its owners. A miss visits every project.
   * @evidence contracts/performance.md#reuse-equivalent-work The lazy index serves later edits until publication updates or retires it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The index holds one contribution per distinct key and project pair. No history of edits or stale records is kept.
   */
  public invalidate(key?: string): void {
    if (key !== undefined && this.listings.size > 1) {
      if (this.owners === undefined) {
        this.owners = new Map();
        for (const [project, record] of this.listings)
          for (const file of record.inputs)
            this.add(this.keys.get(file)!, project);
      }
      const owners = this.owners.get(key);
      if (owners !== undefined) {
        if (typeof owners === "string") {
          this.listings.get(owners)!.stale = true;
        } else {
          for (const project of owners)
            this.listings.get(project)!.stale = true;
        }
        return;
      }
    }
    for (const listing of this.listings.values()) listing.stale = true;
  }

  private add(key: string, project: string): void {
    const owners = this.owners!;
    const held = owners.get(key);
    if (held === undefined) owners.set(key, project);
    else if (typeof held !== "string") held.add(project);
    else if (held !== project) owners.set(key, new Set([held, project]));
  }

  private remove(key: string, project: string): void {
    const owners = this.owners!;
    const held = owners.get(key);
    if (held === project) owners.delete(key);
    else if (held instanceof Set && held.delete(project) && held.size === 1)
      owners.set(key, held.values().next().value!);
  }
}
