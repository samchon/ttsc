import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { AsyncResource } from "node:async_hooks";
import { createRequire } from "node:module";

import type * as Plan from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import type { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the comparison of file times that `waitPastFileTimeSlack` replaces
 * is the product's own again in the next case of the worker.
 *
 * The replacement stayed, with the clock of the case that asked for it. A case
 * that ran within 100 ms after it named a time just before its present, and the
 * watch took a restored file for one that its build had read.
 *
 * 1. Settle the writes of a fixture: both functions are replaced.
 * 2. Enter the next case: both are the product's own.
 * 3. Settle once more there: the replacement works again, and ends again.
 *
 * @evidence contracts/testing.md#behavioral-verification The helper, the preloaded guard and the module the watch sources require are the real ones.
 * @evidence contracts/testing.md#independent-expectations The functions the module exports before the helper runs are the expected ones.
 * @evidence contracts/testing.md#distinguishing-cases A case that settled and the one after it, twice, so a replacement that is undone only once would show.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the fixture. Entering a case in a context of its own leaves this case the present one.
 */
export async function test_unit_guard_returns_a_replaced_part_of_the_product(): Promise<void> {
  const require = createRequire(import.meta.url);
  const plan =
    require("../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent") as typeof Plan;
  const { enterCase } =
    require("../../../../utils/src/internal/installUnitProcessGuard.cjs") as {
      enterCase: ReturnType<typeof createUnitRefusals>["enter"];
    };
  const { changedBeforeRead, planCompilerDirectoryWatchEvent } = plan;
  const root = TestProject.tmpdir("ttsc-settled-time-");
  for (const round of [1, 2]) {
    await waitPastFileTimeSlack(root);
    assert.notEqual(plan.changedBeforeRead, changedBeforeRead);
    assert.notEqual(
      plan.planCompilerDirectoryWatchEvent,
      planCompilerDirectoryWatchEvent,
    );
    new AsyncResource("next case").runInAsyncScope(() =>
      enterCase(`the case after round ${round}`),
    );
    assert.equal(plan.changedBeforeRead, changedBeforeRead);
    assert.equal(
      plan.planCompilerDirectoryWatchEvent,
      planCompilerDirectoryWatchEvent,
    );
  }
}
