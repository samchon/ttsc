import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { WatchBuildObservation } from "../../../../utils/src/WatchBuildObservation";

/**
 * Verifies watch observations follow actual markers, terminal events and
 * silence, because an end-to-end case trusts them to tell a finished build from
 * a started one.
 *
 * The same portable observer used by WatchSession consumes authored chunks;
 * direct calls distinguish stream splits and queued cycles without a process.
 *
 * 1. Split completion and failure markers across chunks and await actual cycles.
 * 2. Contrast delivered-before-close with unmet observations at error or close.
 * 3. Keep a queued cycle pending, then complete it and observe finite silence.
 * 4. Await a build of a watch that stays silent.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual WatchSession observation owner with chunks, original Error objects and close callbacks. Assertions distinguish starts from completed/failed cycles and reject activity during finite quiet windows. A wait counts as pending only after it has inspected again.
 * @evidence contracts/testing.md#independent-expectations Literal launcher marker grammar fixes cycle counts; authored original errors must remain rejection causes. A start cannot stand for completion, and a failed build still terminates its cycle.
 * @evidence contracts/testing.md#distinguishing-cases Empty, partial, completed and failed markers contrast with unrelated output. Delivered-before-close differs from an unmet marker at close; process and stream errors retain identity. Quiet start/completion/error/close each fail with their own reason, silence succeeds, and a queued start needs its own completion. A wait on a silent watch ends after three inspections. test_watch_build_observation_ends_a_wait_that_only_hears_output owns what does and does not begin that count again.
 * @evidence contracts/testing.md#execution-ownership The normal test-ttsc feature runner discovers this direct portable unit. It imports the shared owner used by WatchSession and invokes only callbacks and timers, without a host, process, compiler, installer or producer.
 */
export async function test_watch_build_observation_uses_actual_markers_and_terminal_events(): Promise<void> {
  const ledger = new TestFailureLedger();
  const original = new Error("original stream error");

  await ledger.rowAsync("split markers and a later close", async () => {
    const watch = new WatchBuildObservation("authored watch");
    assert.equal(watch.completed(), 0);
    assert.equal(watch.hasPendingBuild(), false);
    assert.doesNotThrow(() => watch.assertRunning());
    let completed = false;
    const first = watch.waitForBuilds(1).then(() => {
      completed = true;
    });
    watch.append(
      "[ttsc] rebuilding at first\nnoise watch build complete\n[ttsc] watch bu",
      "stdout",
    );
    watch.append("ild complete\n", "stderr");
    await inspected();
    assert.equal(completed, false);
    assert.equal(watch.completed(), 0);
    assert.equal(watch.hasPendingBuild(), true);
    watch.append(
      "ild complete\n[ttsc] rebuilding at second\n[ttsc] watch build fai",
      "stdout",
    );
    await first;
    assert.equal(watch.completed(), 1);
    assert.equal(watch.hasPendingBuild(), true);
    watch.append("led\n", "stdout");
    await watch.waitForBuilds(2);
    assert.equal(watch.completed(), 2);
    assert.equal(watch.hasPendingBuild(), false);
    assert.match(watch.transcript(), /noise watch build complete/);
    watch.close();
    await watch.waitForBuilds(2);
    await assert.rejects(watch.waitForBuilds(3), /did not reach 3 builds/);
  });

  await ledger.rowAsync("a failed watch", async () => {
    const failed = new WatchBuildObservation("failed watch");
    const missing = failed.waitForBuilds(1);
    failed.fail(original);
    assert.throws(
      () => failed.assertRunning(),
      (error: Error) => error === original,
    );
    await assert.rejects(missing, (error: Error) => error.cause === original);
    await assert.rejects(
      failed.waitForQuiet(0),
      (error: Error) => error === original,
    );
  });

  await ledger.rowAsync("a queued build", async () => {
    const pending = new WatchBuildObservation("queued watch");
    pending.append("[ttsc] rebuilding at first\n", "stderr");
    assert.equal(pending.hasPendingBuild(), true);
    let settled = false;
    const settlement = pending.waitForBuilds(2).then(() => {
      settled = true;
    });
    await inspected();
    assert.equal(settled, false);
    pending.append(
      "[ttsc] watch build complete\n[ttsc] rebuilding at queued\n",
      "stderr",
    );
    await inspected();
    assert.equal(settled, false);
    pending.append("[ttsc] watch build failed\n", "stderr");
    await settlement;
    assert.equal(pending.hasPendingBuild(), false);
    await pending.waitForQuiet(1);
  });

  const rebuilt = /^AssertionError.*: quiet watch rebuilt during an idle/;
  for (const [transition, happen, reason] of [
    [
      "start",
      (watch) => watch.append("[ttsc] rebuilding at next\n", "stdout"),
      rebuilt,
    ],
    [
      "completion",
      (watch) => watch.append("[ttsc] watch build complete\n", "stderr"),
      rebuilt,
    ],
    [
      "error",
      (watch) => watch.fail(original),
      (error: unknown) => error === original,
    ],
    [
      "close",
      (watch) => watch.close(),
      /^AssertionError.*: quiet watch exited during observation/,
    ],
  ] satisfies [
    string,
    (watch: WatchBuildObservation) => void,
    RegExp | ((error: unknown) => boolean),
  ][])
    await ledger.rowAsync(`a quiet window with ${transition}`, async () => {
      const watch = new WatchBuildObservation("quiet watch");
      const quiet = watch.waitForQuiet(10_000);
      happen(watch);
      await assert.rejects(quiet, reason);
    });

  await ledger.rowAsync("a closed watch", async () => {
    const closed = new WatchBuildObservation("closed watch");
    const uncompleted = closed.waitForBuilds(1);
    closed.close();
    assert.throws(() => closed.assertRunning(), /exited during observation/);
    await assert.rejects(uncompleted, /did not reach 1 builds/);
    await assert.rejects(closed.waitForQuiet(0), /exited during observation/);
  });

  await ledger.rowAsync("a silent watch", async () => {
    const silent = new WatchBuildObservation("silent watch", 3);
    silent.append("[ttsc] watching src\n", "stdout");
    await assert.rejects(
      silent.waitForBuilds(1),
      (error: Error) =>
        error.message === "silent watch did not reach 1 builds" &&
        (error.cause as Error).message ===
          "silent watch started and ended no build in 3 inspections:\n[ttsc] watching src\n",
    );
  });
  ledger.throwIfFailed("A watch observation told the wrong state");
}

/**
 * Let every open wait inspect again. `waitFor` does so one turn of the event
 * loop after its last look, and the first of these turns may begin before that
 * look has asked for its own.
 */
async function inspected(): Promise<void> {
  await setImmediate();
  await setImmediate();
}
