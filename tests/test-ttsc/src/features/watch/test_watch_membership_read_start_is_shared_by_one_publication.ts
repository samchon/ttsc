import assert from "node:assert/strict";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { planCompilerDirectoryWatchEvent } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import { watchMembershipReadStart } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchMembershipReadStart";

/**
 * Verifies a burst shares the earliest read of one publication (#3190).
 *
 * 1. Deliver an exact member and then unrelated names to the planner.
 * 2. Count listing traversals and replace the report with an earlier one.
 * 3. Check both pending-root policies and undated or missing projects.
 *
 * @evidence contracts/testing.md#behavioral-verification The event planner consumes a real query over observable listing maps. Both the membership decision and traversal count are visible.
 * @evidence contracts/testing.md#independent-expectations All first reads follow the edit by at least five seconds. The second publication includes a read at that edit.
 * @evidence contracts/testing.md#distinguishing-cases An eager query sees the tracked event, a per-event calculation walks repeatedly, and caching by membership hides a new read time.
 * @evidence contracts/testing.md#execution-ownership Only authored paths, times, case observations and listing maps participate.
 */
export function test_watch_membership_read_start_is_shared_by_one_publication(): void {
  let walks = 0;
  class Listings extends Map<string, { pending?: boolean; since?: number }> {
    override values() {
      ++walks;
      return super.values();
    }
  }
  const listings = new Listings();
  for (let i = 0; i < 128; ++i) listings.set(String(i), { since: 6127 - i });
  const identities = createProjectInputPathIdentityContext({
    caseSensitive: () => true,
    platform: "linux",
    realpath: (location) => location,
  });
  const file = "/src/known.ts";
  const trackedFiles = new Map([[file, file]]);
  const plan = (changed: string, readSince: () => number | undefined) =>
    planCompilerDirectoryWatchEvent({
      changed,
      contentChangedAt: () => 1000,
      event: "change",
      exists: () => true,
      identities,
      isDirectory: () => false,
      location: "/src",
      platform: "linux",
      readSince,
      trackedFiles,
    });
  const first = watchMembershipReadStart(listings);
  assert.deepEqual(plan(file, first).changes, [file]);
  assert.equal(walks, 0);
  for (let i = 0; i < 256; ++i)
    assert.equal(plan("/src/other" + i + ".ts", first).refresh, false);
  assert.equal(first(), 6000);
  assert.equal(first(true), 6000);
  assert.equal(walks, 1, "one listing traversal per publication");
  const replacement = new Listings(listings);
  replacement.set("0", { since: 1000 });
  assert.equal(
    plan("/src/new.ts", watchMembershipReadStart(replacement)).refresh,
    true,
  );
  assert.equal(walks, 2);

  for (const skip of [true, false]) {
    for (const known of [true, false]) {
      const pending = new Listings();
      pending.set("root", { pending: true });
      pending.set("reference", known ? { since: 0 } : {});
      const query = watchMembershipReadStart(pending);
      walks = 0;
      assert.equal(query(skip), skip && known ? 0 : undefined);
      assert.equal(query(!skip), !skip && known ? 0 : undefined);
      assert.equal(query(), undefined);
      assert.equal(walks, 1);
    }
  }
  assert.equal(watchMembershipReadStart(new Listings())(), undefined);
}
