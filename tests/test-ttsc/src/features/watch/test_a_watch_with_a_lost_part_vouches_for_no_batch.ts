import assert from "node:assert/strict";
import path from "node:path";

import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that no batch counts as complete after a part of the watch was
 * lost, until somebody has looked at everything it may have missed.
 *
 * A lost watch may stay silent for good. A batch that still vouched for its
 * list would leave an edit out, and one that asks for everything forever would
 * make each save as slow as the first check (samchon/ttsc#2991).
 *
 * 1. Lose a watch: each batch asks for a whole Program, or for a reload where the
 *    loss or a change needs one.
 * 2. Have every watch stand again: the next batch asks for everything one last
 *    time, unless another loss comes before it (samchon/ttsc#3642).
 * 3. Compare every input while a watch is missing: the next batch is an ordinary
 *    one, but no later batch, no later loss and no change that the comparison
 *    found (samchon/ttsc#3905).
 *
 * @evidence contracts/testing.md#behavioral-verification The real collection takes losses, returns, comparisons and events, and answers each batch and whether changes may be missing.
 * @evidence contracts/testing.md#independent-expectations Each batch is written out by hand from what came before it.
 * @evidence contracts/testing.md#distinguishing-cases Equal edits follow a working watch, a loss, a loss that needs a reload, a return, a return that a new loss overtook, and a complete, an incomplete and an outdated comparison.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without a watcher, a host or a file.
 */
export function test_a_watch_with_a_lost_part_vouches_for_no_batch(): void {
  const file = path.resolve("main.ts");
  const ordinary = { changed: [file], complete: true };
  const program = { changed: [file], invalidate: true };
  const ledger = new TestFailureLedger();

  ledger.row("a lost watch", () => {
    const pending = new PendingResidentCheckWatchChanges();
    assert.equal(pending.mayMissChanges, false);
    pending.lose();
    for (let cycle = 0; cycle < 2; ++cycle) {
      assert.equal(pending.mayMissChanges, true);
      pending.push({ kind: "compiler", path: file });
      assert.deepEqual(pending.take(), program);
      pending.pushDelegated();
      assert.deepEqual(
        pending.take(),
        { invalidate: true },
        "a delegated change does not vouch for the root project",
      );
      assert.deepEqual(pending.take(), { invalidate: true });
      pending.push({ kind: "config" });
      assert.deepEqual(pending.take(), { reload: true });
    }
  });

  ledger.row("every watch stands again", () => {
    const pending = new PendingResidentCheckWatchChanges();
    const edit = () => {
      pending.push({ kind: "compiler", path: file });
      return pending.take();
    };
    pending.regain();
    assert.equal(pending.mayMissChanges, false);
    assert.deepEqual(edit(), ordinary);

    pending.lose();
    assert.deepEqual(edit(), program);
    pending.regain();
    assert.equal(pending.mayMissChanges, true, "nobody read what was missed");
    pending.pushDelegated();
    assert.deepEqual(pending.take(), { invalidate: true });
    assert.equal(pending.mayMissChanges, false);
    pending.pushDelegated();
    assert.deepEqual(pending.take(), { delegated: true });
    assert.deepEqual(edit(), ordinary);
  });

  ledger.row("another loss before the last full batch", () => {
    const pending = new PendingResidentCheckWatchChanges();
    const edit = () => {
      pending.push({ kind: "compiler", path: file });
      return pending.take();
    };
    pending.lose(true);
    pending.regain();
    pending.lose();
    for (let cycle = 0; cycle < 2; ++cycle)
      assert.deepEqual(edit(), { reload: true }, "the new loss was dropped");
    pending.regain();
    assert.deepEqual(edit(), { reload: true });
    assert.deepEqual(edit(), ordinary);
  });

  for (const [name, reload, lossy] of [
    ["a comparison after a loss", undefined, program],
    ["a comparison after a loss that needs a reload", true, { reload: true }],
  ] as const)
    ledger.row(name, () => {
      const pending = new PendingResidentCheckWatchChanges();
      const edit = (): void => pending.push({ kind: "compiler", path: file });
      // The loss can be told after the edit that the batch keeps.
      edit();
      pending.lose(reload);
      pending.compare(true);
      assert.equal(pending.mayMissChanges, false);
      assert.equal(pending.lost, true, "the watch is still missing");
      assert.deepEqual(pending.take(), ordinary);
      assert.equal(pending.mayMissChanges, true, "the answer outlived a batch");
      edit();
      assert.deepEqual(pending.take(), lossy);

      pending.compare(true);
      pending.pushDelegated();
      assert.deepEqual(pending.take(), { delegated: true });

      edit();
      pending.compare(true);
      pending.compare(false);
      assert.deepEqual(pending.take(), lossy, "an incomplete comparison");

      edit();
      pending.compare(true);
      pending.lose();
      assert.deepEqual(pending.take(), lossy, "a loss after the comparison");

      pending.push({ kind: "config" });
      pending.compare(true);
      assert.deepEqual(pending.take(), { reload: true }, "a change it found");

      pending.regain();
      pending.compare(true);
      edit();
      assert.deepEqual(pending.take(), ordinary);
      assert.equal(pending.lost, false);
    });

  ledger.throwIfFailed("a lossy watch vouched for a batch");
}
