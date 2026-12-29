import assert from "node:assert/strict";

import { joinWorkspaceInput } from "../../../../../packages/ttsc/src/compiler/internal/build/joinWorkspaceInput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the observations of two readers of one path are joined to the one
 * that tells more, or to a mark that matches nothing when they disagree.
 *
 * Two readers that disagree saw the path before and after an edit, so the build
 * used both states. Keeping either of them would hide that edit from the watch
 * (samchon/ttsc#2506).
 *
 * 1. Join two observations that agree, in both orders: the listing or digest stays
 *    before the physical path, and that before the bare kind.
 * 2. Join two that cannot both hold, in both orders: `moved` stays, also against
 *    an observation that comes later.
 * 3. Join a reader that cannot tell what it saw: nothing is left to compare.
 *
 * @evidence contracts/testing.md#behavioral-verification The production join fills a fresh record for every order.
 * @evidence contracts/testing.md#independent-expectations Each expected side follows from what the observations say of one path: a file has a digest and no listing, a directory a listing and no digest.
 * @evidence contracts/testing.md#distinguishing-cases Pairs that agree against pairs that differ within one side or between a side and a kind, and an unknown observation alone, first and last.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored texts; no file, process or watcher is involved.
 */
export function test_joined_workspace_observations_keep_the_side_that_tells_more(): void {
  const ledger = new TestFailureLedger();
  const row = (
    name: string,
    order: readonly (string | undefined)[],
    expected: string,
  ): void =>
    ledger.row(name, () => {
      const joined: Record<string, string> = {};
      for (const observed of order)
        joinWorkspaceInput(joined, "/workspace/entry", observed);
      assert.deepEqual(joined, { "/workspace/entry": expected });
    });

  const text = "sha256:aa";
  const listing = "entries:0";
  const link = "realpath:/workspace";
  for (const [name, left, right, expected] of [
    ["a digest and the same digest", text, text, text],
    ["a digest and a file", text, "file", text],
    ["a digest and a physical path", text, link, text],
    ["a listing and a directory", listing, "directory", listing],
    ["a listing and a physical path", listing, link, listing],
    ["a physical path and a directory", link, "directory", link],
    ["a physical path and a file", link, "file", link],
    ["two digests", text, "sha256:bb", "moved"],
    ["a digest and nothing", text, "missing", "moved"],
    ["a digest and a directory", text, "directory", "moved"],
    ["two listings", listing, "entries:1", "moved"],
    ["a listing and nothing", listing, "missing", "moved"],
    ["two physical paths", link, "realpath:/workspace/packages", "moved"],
    ["a file and nothing", "file", "missing", "moved"],
    ["the mark and a digest", "moved", text, "moved"],
    ["the mark and a physical path", "moved", link, "moved"],
  ] as const) {
    row(name, [left, right], expected);
    row(`${name}, the other way round`, [right, left], expected);
  }
  for (const [name, order] of [
    ["an unknown observation alone", [undefined]],
    ["a digest before an unknown observation", [text, undefined]],
    ["an unknown observation before a digest", [undefined, text]],
  ] as const)
    row(name, order, "moved");
  ledger.throwIfFailed("joined observations failed");
}
