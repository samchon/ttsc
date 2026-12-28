import assert from "node:assert/strict";

import { joinWorkspaceInput } from "../../../../../packages/ttsc/src/compiler/internal/build/joinWorkspaceInput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the observations of two readers of one path are joined to the one that
 * tells more, or to a mark that matches nothing when they disagree.
 *
 * Two readers that disagree saw the path before and after an edit, so the build
 * used both states. Keeping either of them would hide that edit from the watch
 * (samchon/ttsc#2506).
 *
 * 1. Join two observations that agree, in both orders: the listing or digest
 *    stays before the physical path, and that before the bare kind.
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
    order: readonly (string | undefined)[],
    expected: string,
  ): void =>
    ledger.row(order.join(" + "), () => {
      const joined: Record<string, string> = {};
      for (const observed of order)
        joinWorkspaceInput(joined, "/workspace/entry", observed);
      assert.deepEqual(joined, { "/workspace/entry": expected });
    });

  const text = "sha256:aa";
  const listing = "entries:0";
  const link = "realpath:/workspace";
  for (const [left, right, expected] of [
    [text, text, text],
    [text, "file", text],
    [text, link, text],
    [listing, "directory", listing],
    [listing, link, listing],
    [link, "directory", link],
    [link, "file", link],
    [text, "sha256:bb", "moved"],
    [text, "missing", "moved"],
    [text, "directory", "moved"],
    [listing, "entries:1", "moved"],
    [listing, "missing", "moved"],
    [link, "realpath:/workspace/packages", "moved"],
    ["file", "missing", "moved"],
    ["moved", text, "moved"],
    ["moved", link, "moved"],
  ] as const) {
    row([left, right], expected);
    row([right, left], expected);
  }
  for (const order of [[undefined], [text, undefined], [undefined, text]])
    row(order, "moved");
  ledger.throwIfFailed("joined observations failed");
}
