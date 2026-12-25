import assert from "node:assert/strict";

import { watchMembershipReadCovers } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchMembershipReadCovers";

/**
 * Verifies a superseding report answers even a large queued batch only
 * when it read after every event (#3178).
 *
 * 1. Check unknown, equal and strictly later read times out of order.
 * 2. Require a decision at the first uncovered event without reading ahead.
 * 3. Place a same-tick event last in a batch larger than a JS argument list.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production coverage predicate with recorded timestamps and observes both its answer and the entries it reads.
 * @evidence contracts/testing.md#independent-expectations A timestamp of six covers events through five. It cannot cover an event at six regardless of the position in the batch.
 * @evidence contracts/testing.md#distinguishing-cases Using the last time misses earlier high values. A spread call fails on the large batch. A full scan touches the guarded suffix.
 * @evidence contracts/testing.md#execution-ownership The timestamps and guarded event belong to this invocation and require no clock or disk.
 */
export function test_watch_membership_read_covers_all_events(): void {
  const events = [{ at: 2 }, { at: 5 }, { at: 1 }];
  assert.equal(watchMembershipReadCovers(undefined, events), false);
  assert.equal(watchMembershipReadCovers(5, events), false);
  assert.equal(watchMembershipReadCovers(6, events), true);

  const batch = Array<{ at: number }>(262_144).fill({ at: 5 });
  assert.equal(watchMembershipReadCovers(6, batch), true);
  batch[batch.length - 1] = { at: 6 };
  assert.equal(watchMembershipReadCovers(6, batch), false);

  const unread = {
    get at(): number {
      return assert.fail("read beyond the decisive event");
    },
  };
  assert.equal(watchMembershipReadCovers(undefined, [unread]), false);
  assert.equal(watchMembershipReadCovers(4, [{ at: 5 }, unread]), false);
}
