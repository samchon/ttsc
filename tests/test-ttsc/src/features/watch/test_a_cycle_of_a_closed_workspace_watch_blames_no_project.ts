import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { openWorkspaceProjects } from "../../internal/openWorkspaceProjects";

/**
 * Verifies a cycle that the end of the watch overtakes prints no error for the
 * projects it could not check, and that a later cycle checks none.
 *
 * Ending the watch closes the sessions under a running check. The user who asked
 * for the end would otherwise read a failure for every project that was still
 * waiting.
 *
 * 1. End the watch inside the check of the first of two projects, which then
 *    answers or fails: the second is never opened, the first is released, and
 *    the cycle prints no error.
 * 2. Run a further cycle of each kind: nothing is checked or opened. The
 *    asynchronous one prints no error, and the synchronous one fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch runs its cycles over supplied parts, and the case reads the printed text and every call.
 * @evidence contracts/testing.md#independent-expectations Nothing is wrong with the authored projects, so any printed error is one of the end itself.
 * @evidence contracts/testing.md#distinguishing-cases A check that still answers against one that the end breaks; cycles during and after the end. What may be called at each moment of the end belongs to the unit of the closed parts.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_cycle_of_a_closed_workspace_watch_blames_no_project(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-closed-cycle-"),
  );
  const ledger = new TestFailureLedger();
  for (const [name, throws] of [
    ["the check still answers", false],
    ["the end breaks the check", true],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const watch = openWorkspaceProjects(root, "resident", {
        b: [{ closes: true, throws }],
      });
      const overtaken = await watch.cycle(["b", "c"]);
      await watch.watch.close();
      assert.equal(overtaken.stderr, "");
      assert.deepEqual(watch.take().sort(), [
        "b begin",
        "b check {}",
        "b close",
        "b end",
        "b leave",
        'b refresh [false,null,null,"reportFollows"]',
      ]);

      assert.equal((await watch.cycle(["b", "c"])).stderr, "");
      const synchronous = watch.watch.checks()(watch.config("consumer"), [
        watch.config("b"),
      ]);
      assert.equal(synchronous.status, 2);
      assert.deepEqual(watch.take(), []);
    });
  ledger.throwIfFailed("a closed watch blamed a project");
}
