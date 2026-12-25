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
 * and its keys are unchanged. Only project paths outlive a publication.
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
  private readonly byProject = new Map<string, Set<string>>();

  public publish(listings: Listings, keys: MemberKeys, rekeyed: boolean): void {
    if (rekeyed || listings.size <= 1) this.byProject.clear();
    else
      for (const [project, record] of this.listings)
        if (record.inputs !== listings.get(project)?.inputs)
          this.byProject.delete(project);
    this.listings = listings;
    this.keys = keys;
  }

  public invalidate(key?: string): void {
    let owned = false;
    if (key !== undefined && this.listings.size > 1) {
      for (const [project, listing] of this.listings) {
        let inputs = this.byProject.get(project);
        if (inputs === undefined) {
          inputs = new Set<string>();
          for (const input of listing.inputs) inputs.add(this.keys.get(input)!);
          this.byProject.set(project, inputs);
        }
        if (!inputs.has(key)) continue;
        listing.stale = true;
        owned = true;
      }
    }
    if (!owned) for (const listing of this.listings.values()) listing.stale = true;
  }
}
