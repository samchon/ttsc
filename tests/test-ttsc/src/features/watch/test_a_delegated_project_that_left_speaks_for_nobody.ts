import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { openWorkspaceProjects } from "../../internal/openWorkspaceProjects";

/**
 * Verifies a delegated project that no cycle reaches any more is closed once,
 * and says nothing from the moment it left.
 *
 * Its watch and its session close in the background. An event that is still
 * under way then concerns a project nobody asks about, and a second project
 * under the same config must not be spoken for by the first.
 *
 * 1. Leave a project out of a cycle: its watch and its session close, and a
 *    refusal of either is told. A cycle that was interrupted closes nothing.
 * 2. Hold that close and send every kind of late event, from the project itself
 *    and from another one that leaves beside it: nobody is told.
 * 3. Open the project again: late events of the first watch change nothing, and
 *    the events and the end of the second one are told.
 * 4. End the watch meanwhile, or let a close fail: every part is closed once, the
 *    end waits for all of them, and later events are silent.
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch runs settle, whenIdle and close. Every call to its parts and its owner is recorded in order.
 * @evidence contracts/testing.md#independent-expectations The unit decides which cycle leaves a project out and when each close ends, so what may still be heard is known.
 * @evidence contracts/testing.md#distinguishing-cases Each late event is sent through a watch that left and through a live one of the same config. A rejected wait is silent for the first and told for the second.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_delegated_project_that_left_speaks_for_nobody(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-left-"),
  );
  const ledger = new TestFailureLedger();
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  /** A watch whose last cycle reached these projects and is settled. */
  const open = async (names: string[], refused: string[] = []) => {
    const watch = openWorkspaceProjects(root, "resident", {}, {}, refused);
    await watch.cycle(names);
    await watch.watch.settle();
    watch.take();
    return watch;
  };

  // 1.
  await ledger.rowAsync("a project nobody reaches any more", async () => {
    const watch = await open(["a"], ["a close", "a leave"]);
    await watch.cycle(["b"]);
    await watch.watch.settle();
    assert.deepEqual(watch.take().slice(-6), [
      "a close",
      "error a: refused",
      "a leave",
      "error a: refused",
      'b refresh [true,["index.ts"],7]',
      "b follow 0",
    ]);
  });
  await ledger.rowAsync("an interrupted cycle", async () => {
    const watch = await open(["a"]);
    await watch.watch.settle(false);
    assert.deepEqual(watch.take(), []);
  });

  // 2.
  await ledger.rowAsync("two projects that leave together", async () => {
    const watch = await open(["a", "b"]);
    const old = watch.hearing("b");
    const release = watch.hold("a");
    const evicting = watch.watch.settle();
    await turn();
    const during = watch.take();
    old.onInputChange({ kind: "compiler", path: "late.ts" });
    old.onFailure(new Error("late"));
    const late = watch.take();
    release();
    await evicting;
    await watch.watch.close();
    assert.ok(during.includes("a close"));
    assert.ok(!during.includes("a leave"));
    assert.deepEqual(late, [], "an evicted project still delivered");
    assert.deepEqual([...during, ...watch.take()].sort(), [
      "a close",
      "a leave",
      "b close",
      "b leave",
    ]);
  });

  // 3.
  await ledger.rowAsync("a project and its replacement", async () => {
    const watch = await open(["a"]);
    const old = watch.hearing("a");
    const stale = watch.asked[0]!.onStaleWatchInputs!;
    const release = watch.hold("a");
    const evicting = watch.watch.settle();
    old.onInputChange({ kind: "compiler", path: "gone.ts" });
    old.onTopologyChange();
    release();
    await evicting;
    assert.ok(!watch.take().includes("change"));
    await watch.cycle(["a"]);
    await watch.watch.settle();
    watch.take();
    stale();
    old.onTopologyChange();
    old.onError(watch.config("a"), new Error("late"));
    old.onFailure(new Error("late"));
    old.onProjectInputWatchUnavailable!(["gone"]);
    assert.equal(await old.onRepeatedRewrite!("gone.ts"), "unknown");
    assert.equal(await old.onMembershipCandidates!(["gone.ts"]), "unknown");
    assert.equal(await old.onUnresolvedLookups!(), undefined);
    assert.deepEqual(watch.take(), []);
    watch.edit("a");
    watch.hearing("a").onFailure(new Error("current"));
    assert.deepEqual(watch.take(), ["change", "failure current"]);
    await watch.watch.close();
  });
  await ledger.rowAsync("a rejected wait for its events", async () => {
    const watch = await open(["a"], ["a idle", "b idle"]);
    const release = watch.hold("a");
    const waiting = watch.watch.whenIdle();
    const evicting = watch.watch.settle();
    release();
    await Promise.all([waiting, evicting]);
    await watch.cycle(["b"]);
    await watch.watch.settle();
    await assert.rejects(watch.watch.whenIdle(), /refused/);
    await watch.watch.close();
  });

  // 4.
  await ledger.rowAsync("an end while a project leaves", async () => {
    const watch = await open(["a"]);
    const release = watch.hold("a");
    const evicting = watch.watch.settle();
    const first = watch.watch.close();
    const second = watch.watch.close();
    let finished = 0;
    const answers = [first, second].map((answer) =>
      answer.then(() => ++finished),
    );
    await turn();
    const before = [finished, watch.take()];
    release();
    await Promise.all([evicting, ...answers]);
    assert.deepEqual(before, [0, ["a close"]]);
    assert.deepEqual(watch.take(), ["a leave"]);
    assert.equal(finished, 2);
  });
  await ledger.rowAsync("closes that throw and reject", async () => {
    const watch = await open(["a", "b"], ["a close", "b leave"]);
    const first = watch.watch.close();
    const again = watch.watch.close();
    const results = await Promise.allSettled([first, again]);
    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.ok(result.reason instanceof AggregateError);
      assert.equal(result.reason.errors.length, 2);
    }
    assert.equal(first, again);
    assert.deepEqual(watch.take(), [
      "a close",
      "a leave",
      "b close",
      "b leave",
    ]);
  });
  await ledger.rowAsync("an event after the end", async () => {
    const watch = await open(["a"]);
    await watch.watch.close();
    watch.take();
    watch.edit("a");
    watch.hearing("a").onTopologyChange();
    assert.deepEqual(watch.take(), []);
  });
  ledger.throwIfFailed("a project that left was heard, or stayed open");
}
