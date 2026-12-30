import assert from "node:assert/strict";

import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { nextTurn, openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies an answer that cannot be delivered to the watch worker ends the
 * watch for everyone who waits, and that a closing worker is sent none.
 *
 * The worker holds its idle barrier until its question is answered. A lost
 * answer would leave every idle caller waiting (samchon/ttsc#3129).
 *
 * 1. Let two callers wait for idle. Ask each kind of question, and refuse the
 *    answer at the port or by the worker: both callers get the one reason, as
 *    does every later request, and the thread is ended by the close.
 * 2. Ask a question, close the watch and answer afterwards: only the close is
 *    sent.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client runs against an authored worker, and the case reads its requests, its promises and the failures it tells.
 * @evidence contracts/testing.md#independent-expectations The refusals are authored, and one lost answer is one failure with one reason.
 * @evidence contracts/testing.md#distinguishing-cases Both kinds of question times both places of a refusal, beside a close that makes the answer needless.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_an_answer_the_watch_worker_never_gets_ends_the_watch(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [question, answer] of [
    [
      { event: "candidates", paths: ["new.ts"], question: 7 },
      "answerCandidates",
    ],
    [{ event: "lookups", question: 8 }, "answerLookups"],
  ] satisfies [WatchTopologyWorkerProtocol.Reply, string][])
    for (const refusal of ["port", "worker"] as const) {
      const name = `${question.event} refused by the ${refusal}`;
      await ledger.rowAsync(name, async () => {
        const { failures, topology, worker } = openWatchClient();
        const reason = new Error(name);
        const outcomes: unknown[] = [];
        const waits = [1, 2].map(() =>
          topology.whenIdle().then(
            () => outcomes.push("idle"),
            (error: unknown) => outcomes.push(error),
          ),
        );
        if (refusal === "port") worker.refusal = reason;
        worker.tell(question);
        await nextTurn();
        if (refusal === "worker") {
          assert.equal(worker.posted.at(-1)!.method, answer);
          worker.reject(reason);
          await nextTurn();
        }
        assert.equal(outcomes.length, 2, "undelivered answer stranded idle");
        await Promise.all(waits);
        const [failure] = failures;
        assert.ok(failure instanceof Error);
        assert.equal(failure.message, reason.message);
        for (const error of outcomes) assert.equal(error, failure);
        worker.refusal = undefined;
        const same = (error: unknown) => error === failure;
        await assert.rejects(topology.refresh(false), same);
        await assert.rejects(topology.close(), same);
        assert.equal(worker.terminated, 1);
        assert.equal(failures.length, 1);
      });
    }

  await ledger.rowAsync("a question answered after the close", async () => {
    const answer = Promise.withResolvers<WatchMembershipAnswer>();
    const { topology, worker } = openWatchClient({
      onMembershipCandidates: () => answer.promise,
    });
    worker.tell({
      event: "candidates",
      paths: ["/project/new.ts"],
      question: 1,
    });
    const left = topology.close();
    answer.resolve("moved");
    await nextTurn();
    assert.deepEqual(
      worker.posted.map(({ method }) => method),
      ["close"],
    );
    worker.accept();
    worker.emit("exit", 0);
    await left;
  });
  ledger.throwIfFailed("an answer that was not delivered was lost");
}
