import assert from "node:assert/strict";

import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { nextTurn, openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies that callers waiting for an idle watch also wait for an open
 * question about a rewritten file, but not past the end of the watch
 * (samchon/ttsc#3115).
 *
 * The worker is idle long before a host has answered. Without the wait, a build
 * that the answer asks for comes after the watch was called idle. Without the
 * end, a closed watch waits for a host that answers nobody.
 *
 * 1. Rewrite one file twice during a build, which leaves one question open. Let
 *    the worker answer two idle requests: neither caller goes on.
 * 2. Answer the question: both go on, and the build is asked for.
 * 3. Close the watch, or lose its worker, before the answer: both are rejected at
 *    once, and the late answer asks for nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client runs against an authored worker and an authored host, and the case reads what the callers and the watch heard.
 * @evidence contracts/testing.md#independent-expectations The first rewrite asks for a build by itself. A second one is requested only by an answer that the watch still takes.
 * @evidence contracts/testing.md#distinguishing-cases The same open question meets an answer, a close and a lost worker.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_idle_waits_for_a_rewrite_question_until_the_watch_ends(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const end of ["close", "failure", "answer"] as const)
    await ledger.rowAsync(end, async () => {
      const reply = Promise.withResolvers<WatchMembershipAnswer>();
      let edits = 0;
      let questions = 0;
      const { topology, worker } = openWatchClient({
        onInputChange: () => ++edits,
        onRepeatedRewrite: () => {
          ++questions;
          return reply.promise;
        },
      });
      const close = async (): Promise<void> => {
        const stopping = topology.close();
        worker.accept();
        worker.emit("exit", 0);
        await stopping;
      };
      topology.beginBuild();
      for (let i = 0; i < 2; ++i)
        worker.tell({
          change: { kind: "compiler", path: "again.ts" },
          changedAt: Number.MAX_SAFE_INTEGER,
          event: "rewrite",
        });
      assert.equal(questions, 1);
      const outcomes: unknown[] = [];
      const wait = () => {
        const idle = topology.whenIdle().then(
          () => outcomes.push("idle"),
          (error: unknown) => outcomes.push(error),
        );
        worker.accept();
        return idle;
      };
      const waits = [wait(), wait()];
      await nextTurn();
      assert.equal(outcomes.length, 0);
      const failure = new Error("worker lost during rewrite");
      if (end === "failure") {
        worker.emit("error", failure);
        worker.emit("exit", 1);
      } else if (end === "close") await close();
      await nextTurn();
      const beforeAnswer = outcomes.slice();
      reply.resolve("moved");
      await Promise.all(waits);
      await nextTurn();
      assert.equal(
        beforeAnswer.length,
        end === "answer" ? 0 : 2,
        "idle still waiting for a retired rewrite",
      );
      if (end === "failure")
        for (const error of beforeAnswer) assert.equal(error, failure);
      else if (end === "close")
        for (const error of beforeAnswer)
          assert.match(String(error), /closing/);
      else {
        assert.deepEqual(outcomes, ["idle", "idle"]);
        await close();
      }
      assert.equal(edits, end === "answer" ? 2 : 1);
    });
  ledger.throwIfFailed("an idle caller waited wrongly for a question");
}
