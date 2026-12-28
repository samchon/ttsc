import assert from "node:assert/strict";

import { WatchListingOwners } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchListingOwners";

/**
 * Verifies known watch edits visit only their owning projects (#3191).
 *
 * 1. Index a shared key among unrelated projects and measure repeat edits.
 * 2. Replace records, transfer ownership, add a third and a fourth owner and
 *    remove three of them.
 * 3. Split the case policy and contract the selection to one project.
 *
 * @evidence contracts/testing.md#behavioral-verification Real invalidations set the stale flags on authored listing records. Observable map and input traversals expose repeated work.
 * @evidence contracts/testing.md#independent-expectations Two project paths explicitly own the shared key. Only the current records for these paths should change.
 * @evidence contracts/testing.md#distinguishing-cases Whole-project scans, duplicate owners, outdated records, forgotten transfers and retained aliases affect separate traversal or flag checks.
 * @evidence contracts/testing.md#execution-ownership All listings, keys and counters belong to this synchronous unit.
 */
export function test_watch_listing_owners_visit_only_projects_sharing_an_edit(): void {
  type Listing = { inputs: string[]; stale: boolean };
  let walks = 0;
  let reads = 0;
  let visits = 0;
  class Projects extends Map<string, Listing> {
    override [Symbol.iterator]() {
      ++walks;
      return super[Symbol.iterator]();
    }
    override values() {
      ++walks;
      return super.values();
    }
    override get(key: string) {
      ++visits;
      return super.get(key);
    }
  }
  class Inputs extends Array<string> {
    override [Symbol.iterator]() {
      ++reads;
      return super[Symbol.iterator]();
    }
  }
  const stale = (projects: Projects) =>
    [...projects].filter(([, entry]) => entry.stale).map(([name]) => name);
  const next = (projects: Projects) => {
    const result = new Projects();
    for (const [name, { inputs }] of projects)
      result.set(name, { inputs, stale: false });
    return result;
  };
  const owners = new WatchListingOwners();
  const initial = new Projects();
  const keys = new Map([
    ["X", "x"],
    ["x", "x"],
    ["y", "y"],
  ]);
  initial.set("one", { inputs: new Inputs("X", "x", "x"), stale: false });
  initial.set("two", { inputs: new Inputs("x"), stale: false });
  for (let i = 0; i < 128; ++i) {
    const name = "other" + i;
    keys.set(name, name);
    initial.set(name, { inputs: new Inputs(name), stale: false });
  }
  owners.publish(initial, keys, false);
  assert.equal(reads, 0);
  owners.invalidate("x");
  assert.deepEqual(stale(initial), ["one", "two"]);
  assert.equal(reads, initial.size);

  const fresh = next(initial);
  for (const record of initial.values()) record.stale = false;
  reads = walks = visits = 0;
  owners.publish(fresh, keys, false);
  for (let i = 0; i < 256; ++i) owners.invalidate("x");
  assert.equal(walks, 0, "a known edit must not walk all projects");
  assert.equal(reads, 0);
  assert.equal(visits, 512);
  assert.deepEqual(stale(fresh), ["one", "two"]);
  assert.deepEqual(stale(initial), []);

  const moved = next(fresh);
  moved.set("one", { inputs: new Inputs("y"), stale: false });
  moved.set("three", { inputs: new Inputs("X"), stale: false });
  reads = 0;
  owners.publish(moved, new Map(keys), false);
  owners.invalidate("x");
  assert.deepEqual(stale(moved), ["two", "three"]);
  assert.equal(reads, 3);
  const joined = next(moved);
  joined.set("one", { inputs: new Inputs("x"), stale: false });
  owners.publish(joined, new Map(keys), false);
  owners.invalidate("x");
  assert.deepEqual(stale(joined), ["one", "two", "three"]);
  const crowded = next(joined);
  crowded.set("four", { inputs: new Inputs("x", "X"), stale: false });
  owners.publish(crowded, new Map(keys), false);
  owners.invalidate("x");
  assert.deepEqual(stale(crowded), ["one", "two", "three", "four"]);
  owners.publish(next(joined), new Map(keys), false);
  const retired = next(moved);
  retired.delete("two");
  owners.publish(retired, new Map(keys), false);
  owners.invalidate("x");
  assert.deepEqual(stale(retired), ["three"]);

  const split = next(moved);
  const sensitive = new Map(keys);
  sensitive.set("X", "X");
  owners.publish(split, sensitive, true);
  owners.invalidate("x");
  assert.deepEqual(stale(split), ["two"]);
  owners.invalidate("config");
  assert.equal(stale(split).length, split.size);

  const sole = new Projects();
  sole.set("one", { inputs: new Inputs("y"), stale: false });
  reads = 0;
  owners.publish(sole, sensitive, false);
  owners.invalidate("y");
  assert.deepEqual(stale(sole), ["one"]);
  assert.equal(reads, 0);
}
