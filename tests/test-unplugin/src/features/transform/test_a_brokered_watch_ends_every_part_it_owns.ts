import assert from "node:assert/strict";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies the last brokered watch ends its registration, its channel and its
 * process, whichever of these steps fails, and also when no answer comes.
 *
 * A step that is skipped leaves a process behind for the life of the host, and
 * its handles keep directories from being removed on Windows.
 *
 * 1. Open a watch the process never answers, and let its wait run out.
 * 2. Close a watch while none, one, two or all of its steps fail.
 * 3. Assert every step ran, and the first failure is the one reported.
 *
 * @evidence contracts/testing.md#behavioral-verification openBrokeredWatch runs over a supplied process whose steps are recorded in order.
 * @evidence contracts/testing.md#independent-expectations Three owned parts need three steps. The first failure is the cause, and a later one may only follow from it.
 * @evidence contracts/testing.md#distinguishing-cases A timeout against a close, and four sets of failing steps. A close must not count as a failure of the watch.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers this backend on every system. No process runs, the wait lasts one millisecond, and the helpers of this process are restored.
 */
export async function test_a_brokered_watch_ends_every_part_it_owns(): Promise<void> {
  const ledger = new TestFailureLedger();
  const helpers = supplyWatchHelpers();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-brokered-endings-"),
  );
  const open = (timeout?: number) => {
    let failures = 0;
    const watch = openBrokeredWatch([{ directory: root }], {
      allEvents: true,
      drains: true,
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      sink: {
        event: () => undefined,
        failed: () => (failures += 1),
        gap: () => undefined,
        unattributed: () => undefined,
        unproven: () => undefined,
      },
      ...(timeout === undefined ? {} : { timeout }),
    });
    return { failures: () => failures, watch };
  };
  try {
    await ledger.rowAsync("a process that never answers", async () => {
      const silent = helpers.startBroker();
      const abandoned = open(1);
      await abandoned.watch.ready;
      assert.equal(abandoned.failures(), 1);
      assert.equal(silent.current.registrations.size, 0);
      assert.equal(silent.child.kills, 1);
      assert.equal(WATCH_BROKER.current, undefined);
      assert.deepEqual(silent.references, [true, false]);
    });
    for (const [failing, reported] of [
      [["remove", "close", "kill"], /remove/],
      [["close", "kill"], /close/],
      [["kill"], /kill/],
      [[], undefined],
    ] as const)
      await ledger.rowAsync(`failing: ${failing.join(", ")}`, async () => {
        const { child, current } = helpers.startBroker();
        const { failures, watch } = open();
        const steps: string[] = [];
        const step = (name: string): void => {
          steps.push(name);
          if ((failing as readonly string[]).includes(name))
            throw new Error(name);
        };
        current.transport = {
          close: () => step("close"),
          reference: () => undefined,
          send: () => {
            step("remove");
            return true;
          },
        };
        Object.assign(child, { kill: () => step("kill") });
        if (reported === undefined) watch.close();
        else assert.throws(() => watch.close(), reported);
        assert.deepEqual(steps, ["remove", "close", "kill"]);
        assert.equal(WATCH_BROKER.current, undefined);
        await watch.ready;
        assert.equal(failures(), 0, "a close is no failure of the watch");
      });
  } finally {
    helpers.dispose();
  }
  ledger.throwIfFailed("the end of a brokered watch");
}
