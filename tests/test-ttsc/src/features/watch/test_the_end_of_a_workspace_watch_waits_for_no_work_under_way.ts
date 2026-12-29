import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextTurn } from "../../internal/authorWatchChannel";
import {
  type WorkspaceProjectReport,
  type WorkspaceProjects,
  openWorkspaceProjects,
} from "../../internal/openWorkspaceProjects";

/** One piece of work that the end of the watch overtakes. */
interface IRow {
  /** The calls up to the one that is still under way. */
  calls: string[];
  /** What that call fails with, once the watch has ended. */
  failure?: Error;
  /** The calls that may still follow it. */
  late: string[];
  name: string;
  /** The calls that end the watch. */
  released: string[];
  reports?: WorkspaceProjectReport[];
  /** Start the work, and answer with the errors that it prints. */
  work: (watch: WorkspaceProjects) => Promise<string>;
}

/**
 * Verifies the end of a workspace watch is complete while a check or a refresh
 * of one of its projects still runs, and that the work goes no further when it
 * answers later.
 *
 * A user ends a watch at any moment. An end that waited for the running check
 * would keep the terminal busy for as long as a whole project is checked.
 *
 * 1. Keep the first check of the first of two projects under way and end the
 *    watch: the end is complete before the check answers or fails.
 * 2. Do the same under the registration that follows a synchronous check, and
 *    under the refresh of a second check that found another file and another
 *    status.
 * 3. Let the work answer: the second project is never opened, nothing is checked
 *    again, no cycle is asked for and no error is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch runs its cycle, its settlement and its shutdown over supplied parts, and the case reads when the shutdown settles and every call.
 * @evidence contracts/testing.md#independent-expectations The authored work answers only after the unit has judged the end, so an end that waits for it cannot be complete. The calls are authored line by line.
 * @evidence contracts/testing.md#distinguishing-cases A check that answers and one that fails, a first registration and a later refresh. What may be called when the end begins inside a call belongs to the unit of the closed parts.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread, watcher or timer starts.
 */
export async function test_the_end_of_a_workspace_watch_waits_for_no_work_under_way(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-ended-under-work-"),
  );
  const check = {
    calls: [
      'b refresh [false,null,null,"reportFollows"]',
      "b begin",
      "b check {}",
    ],
    late: ["b end"],
    released: ["b close", "b leave"],
    work: async (watch: WorkspaceProjects) =>
      (await watch.cycle(["b", "c"])).stderr,
  };
  const settled =
    (names: string[]) =>
    async (watch: WorkspaceProjects): Promise<string> => {
      const { stderr } = watch.watch.checks()(
        watch.config("consumer"),
        names.map(watch.config),
      );
      await watch.watch.settle();
      return stderr;
    };
  const ledger = new TestFailureLedger();
  for (const { calls, failure, late, name, released, reports, work } of [
    { ...check, name: "a check that answers" },
    { ...check, failure: new Error("closed"), name: "a check that fails" },
    {
      calls: ["b check", "c check", "b refresh [false]"],
      late: [],
      name: "a registration",
      released: ["b close"],
      work: settled(["b", "c"]),
    },
    {
      calls: [
        "b check",
        "b refresh [false]",
        "b begin",
        'b check {"reload":true}',
        "b end",
        'b refresh [true,["index.ts","new.ts"],7]',
      ],
      late: [],
      name: "a refresh after a second check",
      released: ["b close", "b leave"],
      reports: [{}, { programFiles: ["index.ts", "new.ts"], status: 1 }],
      work: settled(["b"]),
    },
  ] as IRow[])
    await ledger.rowAsync(name, async () => {
      const watch = openWorkspaceProjects(root, "resident", {
        b: [...(reports ?? [])],
      });
      const under = watch.pause(calls.at(-1)!);
      const printed = work(watch);
      await under.begun;
      assert.deepEqual(watch.take(), calls);

      let ended: unknown = false;
      void watch.watch.close().then(
        () => (ended = true),
        (error: unknown) => (ended = error),
      );
      await nextTurn();
      assert.equal(ended, true, "the end waits for the work under way");
      assert.deepEqual(watch.take(), released);

      under.resume(failure);
      assert.equal(await printed, "");
      assert.deepEqual(watch.take(), late);
      assert.equal(watch.opened.length, 1, "a further project is watched");
    });
  ledger.throwIfFailed("the end of a watch hung on its work or was ignored");
}
