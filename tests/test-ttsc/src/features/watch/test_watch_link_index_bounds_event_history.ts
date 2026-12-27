import assert from "node:assert/strict";
import path from "node:path";

import { WatchLinkIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchLinkIndex";

/**
 * Verifies unrelated notifications under a retained parent cannot accumulate
 * before or after settlement (#3221).
 *
 * 1. Settle distinct ordinary and unusual names under one listing.
 * 2. Ask twice about an unusual name and change a file into a link and back.
 * 3. Overflow the pending names with an actual change at the boundary.
 *
 * @evidence contracts/testing.md#behavioral-verification The index receives real doubts and reports link transitions. The retained map size measures history invisible in the returned changes.
 * @evidence contracts/testing.md#independent-expectations A folder with no links or direct queries for unusual names needs no stored exceptions. A pending overflow must force a new answer.
 * @evidence contracts/testing.md#distinguishing-cases Repeated small batches expose negative retention. Aliases share a transition. A duplicate at capacity keeps the exact answer. An extra distinct name requires recovery.
 * @evidence contracts/testing.md#execution-ownership The unit owns a virtual folder and counts the metadata and listing requests of the production index.
 */
export function test_watch_link_index_bounds_event_history(): void {
  const parent = path.resolve("held");
  const candidate = path.join(parent, "source.ts");
  const unusual = path.join(parent, "caf\u00e9");
  const noise = (i: number): string => path.join(parent, `noise-${i}.log`);
  let linked = false;
  let listings = 0;
  let probes = 0;
  const alias = path.join(parent, "SOURCE.ts");
  const links = new WatchLinkIndex(
    (name) => (name === alias ? candidate : name),
    () => {
      ++listings;
      return [{ name: "source.ts", isSymbolicLink: () => linked }];
    },
    (file) => {
      ++probes;
      return linked && (file === candidate || file === alias);
    },
  );
  assert.equal(links.has(candidate), false);
  for (let i = 0; i < 2048; i++) {
    links.doubt(noise(i));
    links.doubt(unusual + i);
    assert.deepEqual(links.settle(), []);
  }
  assert.equal(listings, 1);
  assert.equal(
    links["parents"].get(parent)?.size,
    0,
    "retained ordinary event names",
  );
  probes = 0;
  assert.equal(links.has(unusual), false);
  assert.equal(links.has(unusual), false);
  assert.equal(probes, 1);
  for (const value of [true, false]) {
    linked = value;
    links.doubt(candidate);
    links.doubt(alias);
    assert.deepEqual(links.settle(), [candidate]);
    assert.equal(links.has(candidate), value);
  }
  assert.equal(probes, 3);

  for (let i = 0; i < 1024; i++) links.doubt(noise(i));
  links.doubt(noise(0));
  assert.deepEqual(links.settle(), []);
  assert.equal(listings, 1);
  for (let i = 0; i < 1024; i++) links.doubt(noise(i));
  linked = true;
  links.doubt(candidate);
  for (let i = 1024; i < 4096; i++) links.doubt(noise(i));
  assert.ok(links["named"].size <= 1024);
  assert.equal(links.settle(), undefined);
  assert.equal(links.has(candidate), true);
  assert.equal(listings, 2);
  assert.deepEqual(links.settle(), []);
}
