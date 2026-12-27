import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";

/**
 * Verifies close joins idle requests the worker already accepted (#3267).
 *
 * 1. Answer close before either idle reply and refuse a new request.
 * 2. Cover or interrupt a rewrite between the two idle replies.
 * 3. Lose the worker while the replies are reaching their callers.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercise the real client with two concurrent barriers, a closing worker and a delayed host answer. Check promise outcomes and delivered edits.
 * @evidence contracts/testing.md#independent-expectations The worker joins accepted requests through close. Only an unanswered live rewrite requires cancellation. A worker failure must reach every pending caller.
 * @evidence contracts/testing.md#distinguishing-cases Compare no rewrite, a covering edit, an interrupted question on both sides of the worker reply and a terminal failure. Late answers cannot request work.
 * @evidence contracts/testing.md#execution-ownership The unit supplies one in-process endpoint per scenario. It controls replies and exit without creating workers or replacing globals.
 */
export async function test_watch_idle_accepts_replies_during_shutdown(): Promise<void> {
  for (const mode of ["quiet", "covered", "interrupted", "failure"]) {
    const requests: WatchTopologyWorkerProtocol.Request[] = [];
    const worker = Object.assign(new EventEmitter(), {
      postMessage(request: WatchTopologyWorkerProtocol.Request): void {
        requests.push(request);
      },
      async terminate() {
        worker.emit("exit", 1);
      },
    });
    const send = (message: WatchTopologyWorkerProtocol.Reply) =>
      worker.emit("message", message);
    const reply = (index: number): void => {
      send({ id: requests[index]!.id, ok: true });
    };
    const answer = Promise.withResolvers<WatchMembershipAnswer>();
    const failures: unknown[] = [];
    let edits = 0;
    let questions = 0;
    const client = new AsyncWatchTopology(
      { cwd: process.cwd(), files: [], tsconfig: "tsconfig.json" },
      {
        onError: (_location, error) => {
          throw error;
        },
        onFailure: (error) => failures.push(error),
        onInputChange: () => ++edits,
        onRepeatedRewrite: () => {
          ++questions;
          return answer.promise;
        },
        onTopologyChange: () => assert.fail("unexpected topology change"),
      },
      () => worker,
    );
    const change = { kind: "compiler", path: "generated.ts" } as const;
    if (mode !== "quiet") {
      client.beginBuild();
      for (let i = 0; i < 2; ++i)
        send({ event: "rewrite", change, changedAt: Number.MAX_SAFE_INTEGER });
      assert.equal(questions, 1);
    }
    const idle = [client.whenIdle(), client.whenIdle()];
    if (mode !== "quiet") {
      reply(0);
      // Let the first caller reach the host question before close.
      await Promise.resolve();
      if (mode === "covered")
        send({ event: "input", change, membershipRevision: 1 });
    }
    const closing = client.close();
    const refused = assert.rejects(client.whenIdle(), /closing/);
    assert.deepEqual(
      requests.map((request) => request.method),
      ["whenIdle", "whenIdle", "close"],
    );
    reply(2);
    if (mode === "quiet") reply(0);
    reply(1);
    const failure = new Error("worker lost during shutdown");
    if (mode === "failure") worker.emit("error", failure);
    worker.emit("exit", 0);
    if (mode === "failure") {
      for (const pending of [...idle, closing])
        await assert.rejects(pending, (error: unknown) => error === failure);
      assert.deepEqual(failures, [failure]);
    } else {
      if (mode === "interrupted") {
        for (const pending of idle) await assert.rejects(pending, /closing/);
      } else await Promise.all(idle);
      await closing;
      assert.deepEqual(failures, []);
    }
    await refused;
    answer.resolve("moved");
    await Promise.resolve();
    assert.equal(edits, mode === "quiet" ? 0 : mode === "covered" ? 2 : 1);
  }
}
