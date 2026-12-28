import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorUnresolvedImportWatch } from "../../internal/authorUnresolvedImportWatch";

/**
 * Verifies the compiler's late answer is applied to the imports it was asked
 * about and to no others.
 *
 * 1. Fail the question: it is reported once and not repeated before the next build
 *    reports the same imports, which asks again.
 * 2. Report other imports while a question is open: neither its answer nor its
 *    failure counts, and the new imports are asked for.
 * 3. Close while a question is open: neither an answer nor a failure does
 *    anything.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner takes authored answers over real files; its questions, reports, builds and watches are observed.
 * @evidence contracts/testing.md#independent-expectations Each answer belongs to one authored question, so whether it counts is known before it arrives.
 * @evidence contracts/testing.md#distinguishing-cases An answer and a failure, each in time, after other imports and after the close.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per row over a test-owned directory; no compiler or native watch starts.
 */
export async function test_unresolved_import_watch_applies_only_the_answer_of_its_question(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unresolved-answer-"),
  );
  fs.writeFileSync(path.join(base, "one.ts"), "");
  const stands: UnresolvedImportPlace = {
    kind: "file",
    path: path.join(base, "one.ts"),
  };
  const later: UnresolvedImportPlace = {
    kind: "file",
    path: path.join(base, "later.ts"),
  };
  const failure = new Error("the compiler failed");
  const ledger = new TestFailureLedger();

  await ledger.rowAsync("a failed question", async () => {
    const failing = authorUnresolvedImportWatch();
    await failing.follow("a");
    await failing.fail(0, failure);
    assert.equal(failing.errors.length, 1);
    assert.equal(failing.errors[0], failure);
    assert.equal(failing.watch.pending, undefined);
    assert.equal(failing.questions.length, 1, "nothing asks again by itself");
    await failing.follow("a");
    assert.equal(failing.questions.length, 2, "the next report asks again");
    await failing.answer(1, later);
    assert.equal(failing.watched(), 1);
    await failing.follow("a");
    assert.equal(failing.questions.length, 2);
    assert.equal(failing.errors.length, 1);
    failing.watch.close();
  });

  for (const settle of ["answer", "failure"] as const) {
    await ledger.rowAsync(`${settle} of other imports`, async () => {
      const moving = authorUnresolvedImportWatch();
      await moving.follow("a");
      await moving.follow("b");
      assert.equal(moving.questions.length, 1, "one question at a time");
      if (settle === "answer") await moving.answer(0, stands);
      else await moving.fail(0, failure);
      assert.deepEqual(moving.builds, []);
      assert.deepEqual(moving.errors, []);
      assert.equal(moving.questions.length, 2);
      assert.equal(moving.watched(), 0);
      await moving.answer(1, later);
      assert.equal(moving.watched(), 1);
      assert.equal(moving.watch.pending, undefined);
      moving.watch.close();
    });
    await ledger.rowAsync(`${settle} after the close`, async () => {
      const closing = authorUnresolvedImportWatch();
      await closing.follow("a");
      closing.watch.close();
      if (settle === "answer") await closing.answer(0, stands, later);
      else await closing.fail(0, failure);
      assert.deepEqual(closing.builds, []);
      assert.deepEqual(closing.errors, []);
      assert.equal(closing.watched(), 0);
      assert.equal(closing.watch.pending, undefined);
      await closing.follow("b");
      assert.equal(closing.questions.length, 1);
    });
  }
  ledger.throwIfFailed("an answer was applied to other imports");
}
