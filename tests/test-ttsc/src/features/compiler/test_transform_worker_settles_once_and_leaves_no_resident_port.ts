import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";

import type { TransformProjectWorkerRequest } from "../../../../../packages/ttsc/src/compiler/internal/TransformProjectWorkerRequest";
import { transformProjectInWorker } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInWorker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a transform settles once for every end of its worker, returns only a
 * healthy worker to the pool, and closes its line to the resident hosts.
 *
 * That line listens on a port that keeps the event loop alive. Opened before a
 * worker that cannot start, or left open after one that died, it hangs the
 * caller's process forever.
 *
 * 1. Refuse the worker, as Node's permission model does: the call throws and no
 *    port stays open.
 * 2. Answer, throw, fail, exit and refuse the request: require the outcome, where
 *    the worker went, and that neither a listener nor a port remains.
 * 3. Read the request: the merged environment without the session's pool
 *    capability.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function runs against a worker that lives in this thread behind the pool it takes; the process's own list of active resources shows the port.
 * @evidence contracts/testing.md#independent-expectations Each reply, error and exit code is authored, and Node documents the refusal's code.
 * @evidence contracts/testing.md#distinguishing-cases A refused start, a reply, a serialized failure, an error, an exit and an uncloneable request, each with a second late event that must change nothing.
 * @evidence contracts/testing.md#execution-ownership A unit in one thread; it starts neither a worker nor a process.
 */
export async function test_transform_worker_settles_once_and_leaves_no_resident_port(): Promise<void> {
  const ports = async (): Promise<number> => {
    await new Promise((resolve) => setImmediate(resolve));
    return process
      .getActiveResourcesInfo()
      .filter((name) => name === "MessagePort").length;
  };
  const before = await ports();

  // 1. A worker that cannot start.
  const refused = Object.assign(
    new Error("Access to this API has been restricted"),
    { code: "ERR_ACCESS_DENIED" },
  );
  assert.throws(
    () =>
      transformProjectInWorker({}, undefined, {
        park: () => assert.fail("no worker returns"),
        take: () => {
          throw refused;
        },
      }),
    refused,
  );
  assert.equal(await ports(), before);

  // 2. Every end of a started one.
  const output = { type: "success", typescript: {} };
  const thrown = { message: "plugin failed", name: "Error" };
  const crash = new Error("worker crashed");
  const ledger = new TestFailureLedger();
  for (const [name, end, outcome, kept] of [
    [
      "an answer",
      (worker) => worker.emit("message", { output }),
      { status: "fulfilled", value: output },
      true,
    ],
    [
      "a serialized failure",
      (worker) => worker.emit("message", { thrown }),
      { reason: thrown, status: "rejected" },
      true,
    ],
    [
      "an error",
      (worker) => worker.emit("error", crash),
      { reason: crash, status: "rejected" },
      false,
    ],
    [
      "an exit",
      (worker) => worker.emit("exit", 0),
      {
        reason: new Error(
          "ttsc: the transform worker exited with code 0 before it answered",
        ),
        status: "rejected",
      },
      false,
    ],
    [
      "an uncloneable request",
      () => {
        throw crash;
      },
      { reason: crash, status: "rejected" },
      true,
    ],
  ] satisfies [
    string,
    (worker: EventEmitter) => void,
    PromiseSettledResult<unknown>,
    boolean,
  ][])
    await ledger.rowAsync(name, async () => {
      // A port that an earlier row left open is that row's failure alone.
      const opened = await ports();
      const went: string[] = [];
      const requests: TransformProjectWorkerRequest[] = [];
      const worker = Object.assign(new EventEmitter(), {
        postMessage: (value: TransformProjectWorkerRequest) => {
          requests.push(value);
          if (name === "an uncloneable request") end(worker);
          else
            setImmediate(() => {
              end(worker);
              worker.emit("message", { output: "late" });
            });
        },
        ref: () => worker,
        terminate: async () => {
          went.push("terminated");
          return 0;
        },
      });
      const [settled] = await Promise.allSettled([
        transformProjectInWorker(
          { env: { CALLER: "kept", TTSC_TRANSFORM_POOL: "secret" } },
          undefined,
          {
            park: (parked) => {
              assert.equal(parked, worker);
              went.push("parked");
            },
            take: () => worker as unknown as Worker,
          },
        ),
      ]);
      assert.deepEqual(settled, outcome);
      assert.deepEqual(went, [kept ? "parked" : "terminated"]);
      assert.deepEqual(worker.eventNames(), [], "it leaves no listener");
      assert.equal(await ports(), opened, "it leaves no port");
      // 3. What the worker was asked.
      assert.equal(requests.length, 1);
      const { context, env } = requests[0]!;
      assert.equal(env.CALLER, "kept");
      assert.equal(env.TTSC_TRANSFORM_POOL, undefined);
      assert.deepEqual(context.env, env);
    });
  ledger.throwIfFailed("an end of the worker was settled wrong");
}
