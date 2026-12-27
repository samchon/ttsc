import assert from "node:assert/strict";
import fs from "node:fs";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { authorWatchCompiler } from "../../internal/authorWatchCompiler";

/**
 * Verifies a failed compiler cannot lose a member that follows the end of an
 * older list (#3532).
 *
 * 1. Withdraw a resident report or return an empty array. Fail the next compiler
 *    run after its first file. Require both files from the independent
 *    listing.
 * 2. Repeat after a reload, compiler replacement and possible membership edits.
 * 3. Omit a report without withdrawing it. Require reuse on a certified cycle.
 * 4. Reject a changed prefix even with the same final path.
 *
 * @evidence contracts/testing.md#behavioral-verification A real watch session checks and emits. Its supplied processes report separate resident, fallback and listing answers.
 * @evidence contracts/testing.md#independent-expectations Only the independent listing names the second file after withdrawal. The command log distinguishes fresh proof from reuse.
 * @evidence contracts/testing.md#distinguishing-cases Both kinds of withdrawal contrast with omission. Certified edits can still add imports. A silent watcher certifies nothing. An unchanged failure needs only one compiler command.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. Each temporary installation owns one session and all commands answer in process.
 */
export async function test_watch_session_rechecks_a_fallback_list_after_membership_changes(): Promise<void> {
  for (const emit of [true, false]) {
    const command = emit ? "emit" : "check";
    for (const reason of [
      "withdrawal",
      "empty report",
      "withdrawal on refusal",
      "reload",
      "replaced compiler",
      "invalidation",
      "new file",
      "new import",
      "uncertified edit",
      "uncertified cycle",
    ]) {
      const watch = authorWatchCompiler();
      const { a, b, answer, runs } = watch;
      const run = (change?: ResidentCheckWatchChange) =>
        watch.run(change, { emit });
      try {
        answer.host = { programFiles: [a] };
        assert.deepEqual((await run()).programFiles, [a]);
        let change: ResidentCheckWatchChange = { complete: true };
        if (reason === "withdrawal" || reason === "empty report") {
          answer.host =
            reason === "withdrawal"
              ? { programFilesWithdrawn: true }
              : { programFiles: [] };
          assert.deepEqual((await run()).programFiles, []);
        } else if (reason === "reload") change.reload = true;
        else if (reason === "replaced compiler")
          fs.writeFileSync(watch.binary, "replacement");
        else if (reason === "invalidation") change.invalidate = true;
        else if (reason === "new file") change.changed = [b];
        else if (reason === "new import") {
          fs.writeFileSync(a, 'import "./b";');
          change.changed = [a];
        } else if (reason === "uncertified edit") change = { changed: [a] };
        else if (reason === "uncertified cycle") change = {};
        answer.host =
          reason === "withdrawal on refusal"
            ? { declined: true, programFilesWithdrawn: true }
            : { declined: true };
        const fallen = await run(change);
        assert.deepEqual(
          fallen.programFiles,
          [a, b],
          `accepted a truncated fallback after ${reason}`,
        );
        assert.equal(fallen.status, 1, reason);
        assert.deepEqual(runs, [command, "list"], reason);
        answer.fallback = [a, b];
        assert.deepEqual((await run()).programFiles, [a, b]);
        assert.deepEqual(runs, [command], "the counted list still stands");
      } finally {
        await watch.close();
      }
    }

    const watch = authorWatchCompiler();
    const { a, b, answer, runs } = watch;
    const run = () => watch.run({ complete: true }, { emit });
    try {
      answer.host = { programFiles: [a] };
      await run();
      answer.host = {};
      assert.equal((await run()).programFiles, undefined);
      answer.host = new Error("transport failed");
      assert.deepEqual((await run()).programFiles, [a]);
      assert.deepEqual(runs, [command], "omission preserves the proof");
      answer.host = { programFiles: [a, b] };
      await run();
      answer.host = { declined: true };
      answer.fallback = [b];
      assert.deepEqual((await run()).programFiles, [a, b]);
      assert.deepEqual(runs, [command, "list"], "the last path alone matched");
    } finally {
      await watch.close();
    }
  }
}
