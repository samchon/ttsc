/** One project's normalized input spellings and its invalidation flag. */
type Listing = {
  inputs: readonly string[];
  stale: boolean;
};

type Listings = ReadonlyMap<string, Listing>;
type MemberKeys = ReadonlyMap<string, string>;

/**
 * Route edits to the projects that list the registered member key (#3186).
 * A new report replaces the mutable listing records even if the membership
 * and its keys are unchanged. The index stores project paths so a hit
 * always marks a current record.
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
   * Replace the records to mark. The topology supplies the same keys map
   * only when every project kept its inputs. On a different map, surviving
   * inputs keep their registered keys unless the directory policy changed.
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

  /** An unowned name or a sole project needs no owner selection. */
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
