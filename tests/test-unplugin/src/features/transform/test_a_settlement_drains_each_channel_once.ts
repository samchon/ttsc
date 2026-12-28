import assert from "node:assert/strict";

import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleMutationTrackers } from "../../../../../packages/unplugin/src/core/transform/tracker/settleMutationTrackers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a settlement drains each channel once and marks only the trackers
 * whose drain did not hold.
 *
 * A delivery trusts the silence of a settled tracker. Trackers on one channel
 * wait for the same events, so a drain for each of them asks the watch process
 * the same question again on every delivery.
 *
 * 1. Settle a tracker whose drain held beside one whose drain did not.
 * 2. Settle two trackers of one channel twice, first with a drain that holds and
 *    then with one that does not.
 * 3. Settle two trackers of two channels, one of which rejects.
 *
 * @evidence contracts/testing.md#behavioral-verification settleMutationTrackers settles authored trackers, and the calls of their drains are counted.
 * @evidence contracts/testing.md#independent-expectations One answer covers every event sent before it on its channel, so one drain is enough and a second settlement needs its own.
 * @evidence contracts/testing.md#distinguishing-cases A held drain against an unheld one, one channel against two, and an answer against a rejection. An absent tracker stands among them.
 * @evidence contracts/testing.md#execution-ownership One in-process unit whose drains are scripted. No watcher and no process runs.
 */
export async function test_a_settlement_drains_each_channel_once(): Promise<void> {
  const ledger = new TestFailureLedger();
  const tracker = (
    drain: () => Promise<boolean>,
  ): TtscProjectMutationTracker => ({
    changes: new Set(),
    changesOmitted: false,
    close: () => undefined,
    drain,
    failed: false,
    membershipChanged: false,
  });
  await ledger.rowAsync("a held drain beside an unheld one", async () => {
    const proven = tracker(async () => true);
    const unproven = tracker(async () => false);
    await settleMutationTrackers([proven, undefined, unproven]);
    assert.equal(proven.unverified, undefined, "a held drain proves silence");
    assert.equal(unproven.unverified, true, "an unheld one proves nothing");
  });
  await ledger.rowAsync("two trackers of one channel", async () => {
    let drains = 0;
    let held = true;
    const channel = async (): Promise<boolean> => {
      ++drains;
      return held;
    };
    const together = [tracker(channel), tracker(channel)];
    await settleMutationTrackers(together);
    assert.equal(drains, 1, "one drain serves both");
    assert.deepEqual(
      together.map((each) => each.unverified),
      [undefined, undefined],
    );
    held = false;
    await settleMutationTrackers(together);
    assert.equal(drains, 2, "a later settlement drains again");
    assert.deepEqual(
      together.map((each) => each.unverified),
      [true, true],
    );
  });
  await ledger.rowAsync("a drain that rejects", async () => {
    const failure = new Error("the channel broke");
    let drains = 0;
    const answered = tracker(async () => {
      ++drains;
      return false;
    });
    const broken = tracker(() => Promise.reject(failure));
    await assert.rejects(
      settleMutationTrackers([broken, answered]),
      (error) => error === failure,
    );
    assert.equal(drains, 1, "the other channel was asked too");
    assert.equal(broken.settle, undefined, "the next settlement asks again");
  });
  ledger.throwIfFailed("the settlement of trackers");
}
