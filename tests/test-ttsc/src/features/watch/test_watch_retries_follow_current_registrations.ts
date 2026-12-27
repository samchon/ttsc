import assert from "node:assert/strict";

import { retainWatchRetries } from "../../../../../packages/ttsc/src/launcher/internal/watch/retainWatchRetries";

/**
 * Verifies retry limits follow requested locations across changes (#3199).
 *
 * 1. Drop missing locations while keeping an entry and a link directory.
 * 2. Move between the two registration maps and withdraw the final owner.
 * 3. Count visits with no failures and with a surviving first location.
 *
 * @evidence contracts/testing.md#behavioral-verification The production retention operation mutates the set consulted on a later watch failure.
 * @evidence contracts/testing.md#independent-expectations Only requested values name continuing watches. Map keys and duplicate registrations do not extend a retired location's lifetime.
 * @evidence contracts/testing.md#distinguishing-cases The two maps overlap and use unrelated keys. An empty selection drops all limits. A healthy lane must avoid scanning the selection.
 * @evidence contracts/testing.md#execution-ownership Authored locations and maps use no filesystem or native subscriptions.
 */
export function test_watch_retries_follow_current_registrations(): void {
  const links = new Map([
    ["missing", "common"],
    ["second", "link"],
  ]);
  const entries = new Map([
    ["first", "entry"],
    ["duplicate", "common"],
  ]);
  const ended = new Set(["missing", "link", "entry", "common"]);
  retainWatchRetries(ended, links, entries);
  assert.deepEqual(ended, new Set(["link", "entry", "common"]));
  links.clear();
  entries.set("new", "link");
  retainWatchRetries(ended, links, entries);
  assert.deepEqual(ended, new Set(["link", "entry", "common"]));
  entries.clear();
  retainWatchRetries(ended, links, entries);
  assert.equal(ended.size, 0);

  let visits = 0;
  class Selection extends Map<string, string> {
    override *values() {
      for (const location of super.values()) {
        ++visits;
        yield location;
      }
      return undefined;
    }
  }
  const selected = new Selection([
    ["one", "live"],
    ["two", "unrelated"],
  ]);
  retainWatchRetries(ended, selected);
  assert.equal(visits, 0);
  ended.add("live");
  retainWatchRetries(ended, selected, selected);
  assert.deepEqual(ended, new Set(["live"]));
  assert.equal(visits, 1);
}
