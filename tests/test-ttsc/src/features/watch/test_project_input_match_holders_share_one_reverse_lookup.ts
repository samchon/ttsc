import assert from "node:assert/strict";

import { projectInputMatchHolders } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputMatchHolders";

/**
 * Verifies a project input rescan resolves holders without walking the
 * selected declarations again for each affected path (#3176).
 *
 * 1. Remove a batch of inputs together and retain one unselected alias.
 * 2. Swap two directory targets and introduce another alias for one of them.
 * 3. Check exact holders and the number of selection walks across lookups.
 *
 * @evidence contracts/testing.md#behavioral-verification The same lookup used before watch publication receives a counting declaration map.
 * @evidence contracts/testing.md#independent-expectations The written removals and moves determine each surviving holder. No new match can own a removed key.
 * @evidence contracts/testing.md#distinguishing-cases An eager index walks a file-only batch. Per-key scans revisit the batch for each directory. Keeping a moved alias retains its old match.
 * @evidence contracts/testing.md#execution-ownership All maps and counters belong to this invocation.
 */
export function test_project_input_match_holders_share_one_reverse_lookup(): void {
  let walks = 0;
  class Changes extends Map<string, string | undefined> {
    override [Symbol.iterator]() {
      ++walks;
      return super[Symbol.iterator]();
    }
  }
  const previous = new Map<string, Set<string>>([
    ["a", new Set(["one", "stable"])],
    ["b", new Set(["two"])],
    ["shared", new Set(["gone", "remaining"])],
  ]);
  const changes = new Changes([
    ["one", "b"],
    ["two", "a"],
    ["new", "b"],
    ["gone", undefined],
  ]);
  for (let i = 0; i < 128; ++i) {
    previous.set(`path${i}`, new Set([`id${i}`]));
    changes.set(`id${i}`, undefined);
  }
  const holders = projectInputMatchHolders(previous, changes);
  for (let i = 0; i < 128; ++i)
    assert.equal(holders.retained(`path${i}`), false);
  assert.equal(holders.retained("shared"), true);
  assert.equal(walks, 0, "removed keys walked all changes");

  assert.deepEqual(holders.of("a"), ["stable", "two"]);
  assert.deepEqual(holders.of("b"), ["one", "new"]);
  assert.deepEqual(holders.of("shared"), ["remaining"]);
  assert.deepEqual(holders.of("path0"), []);
  assert.deepEqual(holders.of("b"), ["one", "new"]);
  assert.equal(walks, 1, "directory lookups repeated the selection");
  assert.deepEqual([...previous.get("a")!], ["one", "stable"]);
}
