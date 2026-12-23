import assert from "node:assert/strict";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies the links of the members are read once while their directories
 * stand.
 *
 * A build reports its members anew every time. Reading every directory of
 * packages for each of them costs more than the save itself.
 *
 * 1. Follow a project whose package lies in a virtual store of its workspace: each
 *    directory of packages is listed once.
 * 2. Follow the same members again, then one more in a new directory: nothing is
 *    listed.
 * 3. Install a package beside the others: only that directory is listed, and no
 *    link moved. The source directories hold no packages, and none of those
 *    missing places was resolved.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real directories and links; the listing and the resolution are counted at its own parameters.
 * @evidence contracts/testing.md#independent-expectations The counts follow from which authored directories hold packages and which of them moved.
 * @evidence contracts/testing.md#distinguishing-cases Equal members in the same and in a new map, a new directory of sources, and a moved directory of packages.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_reads_only_what_moved(): Promise<void> {
  const { at, create, files, members, nearer, open, store } =
    await authorMemberLinks();
  const links = open(true);
  try {
    // 1.
    const same = members();
    links.watch.follow(same);
    assert.deepEqual(
      links.listings(),
      [nearer, at("node_modules"), path.dirname(store(1))].sort(),
    );

    // 2.
    links.watch.follow(same);
    links.watch.follow(members());
    files.push(create(at("app", "src", "deep", "value.ts")));
    links.watch.follow(members());
    assert.deepEqual(links.listings(), []);

    // 3.
    create(path.join(nearer, "other", "index.d.ts"));
    files.push(create(at("app", "src", "more", "value.ts")));
    links.watch.follow(members());
    assert.deepEqual(links.listings(), [nearer]);
    assert.deepEqual(await links.moves(), []);
    assert.deepEqual(links.absent, [], "a missing place is not resolved");
  } finally {
    links.watch.close();
  }
}
