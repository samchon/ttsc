import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { openWorkspaceProjects } from "../../internal/openWorkspaceProjects";

/**
 * Verifies a delegated project that was checked without its session has that
 * session load everything at the next check.
 *
 * A synchronous check takes the edits that were noted and starts a compiler of
 * its own. The session never hears of them, so a mere delta would let it answer
 * from a Program that lacks them.
 *
 * 1. Check a project synchronously first: its session checks it once more after
 *    the watch registered, loads everything, and the result is repeated.
 * 2. Check it through the session, then synchronously after an edit: the session
 *    loads everything at its next check.
 * 3. Let the synchronous check throw: the watch is told that no report follows,
 *    the next cycle checks again without an event, and the session loads
 *    everything.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch runs both kinds of cycles over a supplied check and a supplied session, and records what each is asked.
 * @evidence contracts/testing.md#independent-expectations The case decides which side checks each edit, and so which edits the session never heard of.
 * @evidence contracts/testing.md#distinguishing-cases A first check, a check after an edit and one that throws, each followed by the session. The delta of an ordinary edit belongs to the unit of the joined parts.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_synchronous_check_makes_the_session_load_again(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-synchronous-check-"),
  );
  const ledger = new TestFailureLedger();
  type Watch = ReturnType<typeof openWorkspaceProjects>;
  /** Run one synchronous cycle over the project, and return its status. */
  const synchronously = (watch: Watch): number =>
    watch.watch.checks()(watch.config("consumer"), [watch.config("b")]).status;

  await ledger.rowAsync("the first check", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    assert.equal(synchronously(watch), 0);
    assert.deepEqual(watch.take(), ["b check"]);
    await watch.watch.settle();
    assert.deepEqual(watch.take(), [
      "b refresh [false]",
      "b begin",
      'b check {"reload":true}',
      "b end",
      "b follow 0",
    ]);
    assert.equal((await watch.cycle(["b"])).status, 0);
    assert.deepEqual(watch.take(), [], "the replay runs nothing");
    await watch.watch.close();
  });

  await ledger.rowAsync("a check after an edit", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    await watch.cycle(["b"]);
    await watch.watch.settle();
    watch.edit("b");
    watch.take();
    assert.equal(synchronously(watch), 0);
    assert.deepEqual(watch.take(), ["b begin", "b check", "b end"]);
    watch.edit("b");
    watch.take();
    assert.equal((await watch.cycle(["b"])).status, 0);
    assert.deepEqual(watch.take(), [
      "b begin",
      'b check {"reload":true}',
      "b end",
    ]);
    await watch.watch.close();
  });

  await ledger.rowAsync("a check that throws", async () => {
    const watch = openWorkspaceProjects(root, "resident", {
      b: [{}, { throws: true }, { throws: true }],
    });
    await watch.cycle(["b"]);
    await watch.watch.settle();
    watch.edit("b");
    watch.take();
    assert.equal(synchronously(watch), 2);
    await watch.watch.settle();
    assert.deepEqual(watch.take(), [
      "b begin",
      "b check",
      "b end",
      'b refresh [true,null,7,"reportFailed"]',
    ]);
    assert.equal(synchronously(watch), 2, "an old result was repeated");
    assert.deepEqual(watch.take(), ["b begin", "b check", "b end"]);
    assert.equal((await watch.cycle(["b"])).status, 0);
    assert.deepEqual(watch.take(), [
      "b begin",
      'b check {"reload":true}',
      "b end",
    ]);
    await watch.watch.close();
  });
  ledger.throwIfFailed("a session answered from an old Program");
}
