import assert from "node:assert/strict";
import path from "node:path";

import { WatchLinkIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchLinkIndex";

/**
 * Verifies a replacement above a listed parent invalidates the link answers
 * below it even when the replaced directory was never listed (#3221).
 *
 * 1. List two nested holders and a sibling with the same name prefix.
 * 2. Replace their common ancestor and move a link between the two holders.
 * 3. Release one branch at a time, then remove all listings.
 *
 * @evidence contracts/testing.md#behavioral-verification The real index answers before and after a single ancestor event. Reads count listings by holder.
 * @evidence contracts/testing.md#independent-expectations The fixture chooses the one linked file. Only the two holders under the replacement need new listings.
 * @evidence contracts/testing.md#distinguishing-cases Testing only the exact listed path misses both changes. Prefix matching or clearing every listing also loses the sibling.
 * @evidence contracts/testing.md#execution-ownership The exported watch unit supplies names, directory entries and metadata. It starts no native watcher.
 */
export function test_watch_link_index_invalidates_sparse_descendants(): void {
  const root = path.resolve("app");
  const branch = path.join(root, "x");
  const first = path.join(branch, "one", "src");
  const second = path.join(branch, "two", "src");
  const sibling = path.join(root, "x-old", "src");
  const named = (parent: string): string => path.join(parent, "file.ts");
  const listings: string[] = [];
  let linked = first;
  const links = new WatchLinkIndex(
    (name) => name,
    (parent) => {
      listings.push(parent);
      return [{ name: "file.ts", isSymbolicLink: () => parent === linked }];
    },
    (file) => file === named(linked),
  );
  const read = (): boolean[] =>
    [first, second, sibling].map((parent) => links.has(named(parent)));
  assert.deepEqual(read(), [true, false, false]);
  listings.length = 0;
  linked = second;
  links.doubt(branch);
  assert.equal(
    links.settle(),
    undefined,
    "sparse replacement kept an old listing",
  );
  assert.deepEqual(read(), [false, true, false]);
  assert.deepEqual(listings, [first, second]);

  links.relist(first);
  links.doubt(path.dirname(first));
  assert.equal(links.settle(), undefined);
  links.doubt(path.dirname(first));
  assert.deepEqual(links.settle(), []);
  links.doubt(branch);
  assert.equal(links.settle(), undefined);
  assert.equal(links.has(named(second)), true);
  links.retain([sibling]);
  links.doubt(branch);
  assert.deepEqual(links.settle(), []);
  assert.equal(links.has(named(sibling)), false);
  assert.deepEqual(listings, [first, second, second]);
  links.forget();
  assert.equal(links.settle(), undefined);
  links.doubt(root);
  assert.deepEqual(links.settle(), []);
}
